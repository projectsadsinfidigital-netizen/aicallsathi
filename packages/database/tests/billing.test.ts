/**
 * Phase 2 billing rules enforced by Postgres itself: customers can read but
 * never write billing records, tenant isolation of invoices/payments, the access
 * state machine, trial rules, plan-limit enforcement and the expiry sweep.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateTestSubscription,
  addMemberViaInvitation,
  asUser,
  createTestDatabase,
  createTestOrganization,
  createTestUser,
  type TestDatabase,
  type TestUser,
} from '../src/testing/index.js';
import { asService, expectDbError } from './helpers.js';

let t: TestDatabase;
let ownerA: TestUser;
let viewerA: TestUser;
let ownerB: TestUser;
let orgA: string;
let orgB: string;
let subA: string;

const invite = (user: TestUser, orgId: string, email: string) =>
  asUser(t.db, user, (tx) =>
    tx.query(
      `insert into public.invitations (organization_id, email, role_id, token_hash)
       values ($1, $2, (select id from public.roles where key = 'viewer' and organization_id is null),
               encode(sha256(convert_to($2, 'UTF8')), 'hex'))`,
      [orgId, email],
    ),
  );

const billingState = (user: TestUser, orgId: string) =>
  asUser(t.db, user, (tx) => tx.query<{ s: Record<string, any> }>(`select public.get_billing_state($1) as s`, [orgId])).then(
    (r) => r.rows[0]!.s,
  );

beforeAll(async () => {
  t = await createTestDatabase();
  ownerA = await createTestUser(t.db, { email: 'owner@billing-a.test' });
  viewerA = await createTestUser(t.db, { email: 'viewer@billing-a.test' });
  ownerB = await createTestUser(t.db, { email: 'owner@billing-b.test' });
  orgA = await createTestOrganization(t.db, ownerA, 'Billing A', { plan: 'growth' });
  orgB = await createTestOrganization(t.db, ownerB, 'Billing B', { plan: 'starter' });
  await addMemberViaInvitation(t.db, ownerA, orgA, viewerA, 'viewer');
  subA = (await asService<{ id: string }>(t.db, `select id from public.subscriptions where organization_id = $1`, [orgA]))[0]!.id;
  // A paid invoice + payment for org A.
  await asService(
    t.db,
    `insert into public.invoices (organization_id, subscription_id, number, status, currency, subtotal_minor, tax_minor, total_minor, amount_paid_minor)
     values ($1, $2, 'TEST-0001', 'paid', 'INR', 593136, 106764, 699900, 699900)`,
    [orgA, subA],
  );
  await asService(
    t.db,
    `insert into public.subscription_payments (organization_id, subscription_id, provider, environment, provider_payment_id, amount_minor, currency, status)
     values ($1, $2, 'mock', 'mock', 'mock_pay_1', 699900, 'INR', 'succeeded')`,
    [orgA, subA],
  );
});
afterAll(() => t.pglite.close());

describe('catalog', () => {
  it('seeds 4 plans, 12 prices and 24 features', async () => {
    const [counts] = await asService<{ plans: number; prices: number; features: number }>(
      t.db,
      `select (select count(*)::int from public.plans) plans, (select count(*)::int from public.plan_prices) prices,
              (select count(*)::int from public.plan_features) features`,
    );
    expect(counts).toEqual({ plans: 4, prices: 12, features: 24 });
  });

  it('seeds the proposed INR prices (tax-inclusive, 18% GST)', async () => {
    const rows = await asService<{ key: string; amount_minor: string; tax_rate_bps: number }>(
      t.db,
      `select p.key, pp.amount_minor::text, pp.tax_rate_bps from public.plan_prices pp join public.plans p on p.id = pp.plan_id
        where pp.currency = 'INR' and pp.billing_interval = 'month' order by p.sort_order`,
    );
    expect(rows).toEqual([
      { key: 'starter', amount_minor: '249900', tax_rate_bps: 1800 },
      { key: 'growth', amount_minor: '699900', tax_rate_bps: 1800 },
      { key: 'business', amount_minor: '1499900', tax_rate_bps: 1800 },
    ]);
  });

  it('customers can read the public catalog but not change it', async () => {
    const plans = await asUser(t.db, ownerA, (tx) => tx.query(`select key from public.plans order by sort_order`));
    expect(plans.rows.map((r) => r.key)).toEqual(['starter', 'growth', 'business', 'enterprise']);
    const updated = await asUser(t.db, ownerA, (tx) => tx.query(`update public.plans set trial_days = 90 returning id`));
    expect(updated.rows).toHaveLength(0);
    await expectDbError(
      asUser(t.db, ownerA, (tx) => tx.query(`insert into public.plans (key, name) values ('hacked', 'Hacked')`)),
      '42501',
    );
    await expectDbError(
      asUser(t.db, ownerA, (tx) => tx.query(`update public.plan_prices set amount_minor = 1`)),
      '42501',
    );
  });

  it('a Superadmin can edit plans, but price amounts are immutable', async () => {
    const admin = await createTestUser(t.db, { email: 'staff@voxlead.test' });
    await t.db.query(`insert into public.platform_admins (user_id) values ($1)`, [admin.id]);
    const res = await asUser(t.db, admin, (tx) => tx.query(`update public.plans set trial_days = 7 where key = 'starter' returning id`));
    expect(res.rows).toHaveLength(1);
    await expectDbError(
      t.db.query(`update public.plan_prices set amount_minor = 1 where currency = 'INR' and billing_interval = 'month'`),
      'VX422',
      'PRICE_IMMUTABLE',
    );
    const [audit] = await asService<{ actor_type: string }>(
      t.db,
      `select actor_type from public.audit_logs where action = 'plan.updated' order by created_at desc limit 1`,
    );
    expect(audit?.actor_type).toBe('superadmin');
    await asService(t.db, `update public.plans set trial_days = 14 where key = 'starter'`);
  });
});

describe('billing records: read-only for customers, tenant-isolated', () => {
  it('owners read their own invoices and payments', async () => {
    const inv = await asUser(t.db, ownerA, (tx) => tx.query(`select number from public.invoices`));
    expect(inv.rows.map((r) => r.number)).toEqual(['TEST-0001']);
    const pay = await asUser(t.db, ownerA, (tx) => tx.query(`select provider_payment_id from public.subscription_payments`));
    expect(pay.rows).toHaveLength(1);
  });

  it('members without billing.read see no billing records', async () => {
    for (const table of ['subscriptions', 'invoices', 'subscription_payments', 'subscription_events', 'refunds']) {
      const { rows } = await asUser(t.db, viewerA, (tx) => tx.query(`select 1 from public.${table}`));
      expect(rows, table).toHaveLength(0);
    }
  });

  it('other tenants see nothing of org A', async () => {
    const inv = await asUser(t.db, ownerB, (tx) => tx.query(`select 1 from public.invoices where organization_id = $1`, [orgA]));
    expect(inv.rows).toHaveLength(0);
    const subs = await asUser(t.db, ownerB, (tx) => tx.query(`select organization_id from public.subscriptions`));
    expect(subs.rows.every((r) => r.organization_id === orgB)).toBe(true);
    await expectDbError(
      asUser(t.db, ownerB, (tx) => tx.query(`select public.get_billing_state($1)`, [orgA])),
      'VX404',
      'ORGANIZATION_NOT_FOUND',
    );
  });

  it('even owners cannot write subscriptions, invoices, payments or webhook events', async () => {
    const attempts = [
      `update public.subscriptions set status = 'active', current_period_end = now() + interval '10 years'`,
      `insert into public.subscriptions (organization_id, plan_id, status) select '${orgA}', id, 'active' from public.plans limit 1`,
      `update public.invoices set status = 'void'`,
      `delete from public.invoices`,
      `update public.subscription_payments set status = 'refunded'`,
      `insert into public.payment_events (provider, environment, event_id, event_type, signature_verified, payload) values ('stripe','live','x','x',true,'{}')`,
    ];
    for (const sql of attempts) {
      await expectDbError(asUser(t.db, ownerA, (tx) => tx.query(sql)), '42501');
    }
    const [sub] = await asService<{ status: string }>(t.db, `select status from public.subscriptions where id = $1`, [subA]);
    expect(sub?.status).toBe('active');
  });

  it('webhook events are visible to Superadmins only', async () => {
    await asService(
      t.db,
      `insert into public.payment_events (provider, environment, event_id, event_type, signature_verified, payload)
       values ('mock', 'mock', 'evt_1', 'mock.test', true, '{}')`,
    );
    const { rows } = await asUser(t.db, ownerA, (tx) => tx.query(`select 1 from public.payment_events`));
    expect(rows).toHaveLength(0);
  });

  it('anon has no access to billing tables', async () => {
    await expectDbError(
      t.db.transaction(async (tx) => {
        await tx.query('set local role anon');
        return tx.query('select 1 from public.plans');
      }),
      '42501',
    );
  });
});

describe('access state and entitlements', () => {
  it('an active subscription grants the plan features and limits', async () => {
    const s = await billingState(viewerA, orgA);
    expect(s).toMatchObject({ state: 'active', hasAccess: true, plan: { key: 'growth' } });
    expect(s.features.crm_advanced).toBe(true);
    expect(s.features.api_access).toBe(false);
    expect(s.limits).toEqual({ websites: 5, team_members: 10, ai_agents: 5 });
    expect(s.usage.team_members).toBe(2);
  });

  it('within 2 days after period end (webhook latency) access continues as renewal_pending', async () => {
    const org = await createTestOrganization(t.db, ownerA, 'Late renewal', { plan: null });
    await activateTestSubscription(t.db, org, 'starter', { periodEnd: new Date(Date.now() - 86_400_000).toISOString() });
    expect(await billingState(ownerA, org)).toMatchObject({ state: 'renewal_pending', hasAccess: true });
    await asService(t.db, `update public.subscriptions set current_period_end = now() - interval '3 days' where organization_id = $1`, [org]);
    const s = await billingState(ownerA, org);
    expect(s).toMatchObject({ state: 'expired', hasAccess: false });
    expect(Object.values(s.features).every((v) => v === false)).toBe(true);
    expect(s.limits.team_members).toBe(0);
  });

  it('past_due grants access only until the grace period ends', async () => {
    const org = await createTestOrganization(t.db, ownerA, 'Grace', { plan: 'starter' });
    await asService(t.db, `update public.subscriptions set status = 'past_due', grace_ends_at = now() + interval '3 days' where organization_id = $1`, [org]);
    expect(await billingState(ownerA, org)).toMatchObject({ state: 'grace', hasAccess: true });
    await asService(t.db, `update public.subscriptions set grace_ends_at = now() - interval '1 minute' where organization_id = $1`, [org]);
    expect(await billingState(ownerA, org)).toMatchObject({ state: 'expired', hasAccess: false });
  });

  it('paused and cancel-at-period-end-after-end subscriptions do not grant access', async () => {
    const org = await createTestOrganization(t.db, ownerA, 'Paused', { plan: 'starter' });
    await asService(t.db, `update public.subscriptions set status = 'paused' where organization_id = $1`, [org]);
    expect(await billingState(ownerA, org)).toMatchObject({ state: 'paused', hasAccess: false });
    await asService(
      t.db,
      `update public.subscriptions set status = 'active', cancel_at_period_end = true, current_period_end = now() - interval '1 hour' where organization_id = $1`,
      [org],
    );
    expect(await billingState(ownerA, org)).toMatchObject({ state: 'expired', hasAccess: false });
  });
});

describe('trials', () => {
  it('requires billing.manage', async () => {
    const org = await createTestOrganization(t.db, ownerB, 'Trial perms', { plan: null });
    const viewer = await createTestUser(t.db);
    await activateTestSubscription(t.db, org, 'starter');
    await addMemberViaInvitation(t.db, ownerB, org, viewer, 'viewer');
    await asService(t.db, `delete from public.subscriptions where organization_id = $1`, [org]);
    await expectDbError(
      asUser(t.db, viewer, (tx) => tx.query(`select public.start_trial($1, 'growth')`, [org])),
      'VX404',
    );
  });

  it('starts once per organization and once per user; not for custom plans', async () => {
    const user = await createTestUser(t.db);
    const org1 = await createTestOrganization(t.db, user, 'Trial 1', { plan: null });
    const org2 = await createTestOrganization(t.db, user, 'Trial 2', { plan: null });
    expect(await billingState(user, org1)).toMatchObject({ state: 'none', hasAccess: false, trialEligible: true });

    await expectDbError(asUser(t.db, user, (tx) => tx.query(`select public.start_trial($1, 'enterprise')`, [org1])), 'VX404', 'PLAN_NOT_FOUND');
    await asUser(t.db, user, (tx) => tx.query(`select public.start_trial($1, 'growth')`, [org1]));
    const s = await billingState(user, org1);
    expect(s).toMatchObject({ state: 'trialing', hasAccess: true, plan: { key: 'growth' }, trialEligible: false });
    const days = (new Date(s.subscription.trialEndsAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);

    await expectDbError(asUser(t.db, user, (tx) => tx.query(`select public.start_trial($1, 'starter')`, [org1])), 'VX409', 'TRIAL_ALREADY_USED');
    await expectDbError(asUser(t.db, user, (tx) => tx.query(`select public.start_trial($1, 'starter')`, [org2])), 'VX409', 'TRIAL_ALREADY_USED');
  });

  it('a plan with trial_days = 0 has no trial', async () => {
    const user = await createTestUser(t.db);
    const org = await createTestOrganization(t.db, user, 'No trial', { plan: null });
    await asService(t.db, `update public.plans set trial_days = 0 where key = 'business'`);
    await expectDbError(asUser(t.db, user, (tx) => tx.query(`select public.start_trial($1, 'business')`, [org])), 'VX422', 'TRIAL_NOT_AVAILABLE');
    await asService(t.db, `update public.plans set trial_days = 14 where key = 'business'`);
  });
});

describe('entitlement enforcement in the database', () => {
  it('blocks invitations without a subscription (VX402)', async () => {
    const user = await createTestUser(t.db);
    const org = await createTestOrganization(t.db, user, 'Unpaid', { plan: null });
    await expectDbError(invite(user, org, 'x@unpaid.test'), 'VX402', 'SUBSCRIPTION_REQUIRED');
  });

  it('enforces the team_members limit, counting pending invitations', async () => {
    const user = await createTestUser(t.db);
    const org = await createTestOrganization(t.db, user, 'Seats', { plan: 'starter' }); // 3 seats
    await invite(user, org, 'one@seats.test');
    await invite(user, org, 'two@seats.test');
    await expectDbError(invite(user, org, 'three@seats.test'), 'VX402', 'PLAN_LIMIT_REACHED');
  });
});

describe('billing_sweep', () => {
  it('materializes expired trials, ended grace periods and period-end cancellations', async () => {
    const user = await createTestUser(t.db);
    const trialOrg = await createTestOrganization(t.db, user, 'Sweep trial', { plan: null });
    await asUser(t.db, user, (tx) => tx.query(`select public.start_trial($1, 'starter')`, [trialOrg]));
    await asService(t.db, `update public.subscriptions set trial_ends_at = now() - interval '1 minute' where organization_id = $1`, [trialOrg]);

    const cancelOrg = await createTestOrganization(t.db, user, 'Sweep cancel', { plan: 'starter' });
    await asService(
      t.db,
      `update public.subscriptions set cancel_at_period_end = true, current_period_end = now() - interval '1 minute' where organization_id = $1`,
      [cancelOrg],
    );

    const [first] = await asService<{ n: number }>(t.db, `select app.billing_sweep() as n`);
    expect(first!.n).toBeGreaterThanOrEqual(2);
    const statuses = await asService<{ organization_id: string; status: string }>(
      t.db,
      `select organization_id, status from public.subscriptions where organization_id in ($1, $2)`,
      [trialOrg, cancelOrg],
    );
    expect(statuses.find((s) => s.organization_id === trialOrg)?.status).toBe('expired');
    expect(statuses.find((s) => s.organization_id === cancelOrg)?.status).toBe('canceled');
    const events = await asService<{ event_type: string }>(
      t.db,
      `select event_type from public.subscription_events where organization_id = $1 order by created_at`,
      [trialOrg],
    );
    expect(events.map((e) => e.event_type)).toEqual(['trial_started', 'expired']);
    // Audit log mirrors lifecycle events.
    const audit = await asService(t.db, `select 1 from public.audit_logs where organization_id = $1 and action = 'subscription.expired'`, [trialOrg]);
    expect(audit).toHaveLength(1);
    // Idempotent.
    const [again] = await asService<{ n: number }>(t.db, `select app.billing_sweep() as n`);
    expect(again!.n).toBe(0);
  });

  it('cannot be called by customers', async () => {
    await expectDbError(asUser(t.db, ownerA, (tx) => tx.query(`select app.billing_sweep()`)), '42501');
  });

  it('data is never deleted when a subscription ends', async () => {
    const user = await createTestUser(t.db);
    const org = await createTestOrganization(t.db, user, 'Keeps data', { plan: 'starter' });
    await invite(user, org, 'kept@data.test');
    await asService(t.db, `update public.subscriptions set status = 'expired' where organization_id = $1`, [org]);
    const { rows } = await asUser(t.db, user, (tx) => tx.query(`select email from public.invitations where organization_id = $1`, [org]));
    expect(rows).toHaveLength(1);
    const orgRow = await asUser(t.db, user, (tx) => tx.query(`select status from public.organizations where id = $1`, [org]));
    expect(orgRow.rows[0]?.status).toBe('active');
  });
});
