/**
 * Subscription lifecycle through the HTTP API in mock billing mode (the
 * default): trial → checkout → simulated payment → upgrade → scheduled
 * downgrade → renewal → failed payment + grace → recovery → cancellation,
 * plus permissions, entitlement enforcement, Superadmin catalog management
 * and refunds. Tests in each describe block run in order.
 */
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, buildTestApp, setupTestApp, testConfig, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let admin: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let ownerToken: string;
let adminToken: string;
let viewerToken: string;
let outsiderToken: string;
let orgId: string;

const B = () => `/organizations/${orgId}/billing`;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@billing.test' });
  admin = await createTestUser(db, { email: 'admin@billing.test' });
  viewer = await createTestUser(db, { email: 'viewer@billing.test' });
  outsider = await createTestUser(db, { email: 'outsider@other.test' });
  ownerToken = await tokenFor(owner);
  adminToken = await tokenFor(admin);
  viewerToken = await tokenFor(viewer);
  outsiderToken = await tokenFor(outsider);
  const res = await api(app, ownerToken).post('/organizations', { name: 'Billing Co', countryCode: 'IN' });
  orgId = res.body.data.organization.id;
  // Team setup needs seats; remove the temporary subscription afterwards.
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, admin, 'admin');
  await addMemberViaInvitation(db, owner, orgId, viewer, 'viewer');
  await db.query(`delete from public.subscriptions where organization_id = $1`, [orgId]);
});
afterAll(() => db.close());

describe('before subscribing', () => {
  it('a new organization has no access and cannot invite members', async () => {
    const state = await api(app, ownerToken).get(`${B()}/state`);
    expect(state.status).toBe(200);
    expect(state.body.data).toMatchObject({ state: 'none', hasAccess: false, trialEligible: true, billingMode: 'mock', plan: null });
    const invite = await api(app, ownerToken).post(`/organizations/${orgId}/invitations`, { email: 'new@billing.test', role: 'viewer' });
    expect(invite.status).toBe(402);
    expect(invite.body.error.code).toBe('SUBSCRIPTION_REQUIRED');
  });

  it('shows INR prices for an Indian organization', async () => {
    const res = await api(app, viewerToken).get(`${B()}/plans`);
    expect(res.status).toBe(200);
    expect(res.body.data.region).toEqual({ currency: 'INR', provider: 'mock' });
    expect(res.body.data.plans.map((p: { key: string }) => p.key)).toEqual(['starter', 'growth', 'business', 'enterprise']);
    const starter = res.body.data.plans[0];
    expect(starter.prices).toContainEqual(expect.objectContaining({ interval: 'month', currency: 'INR', amountMinor: 249_900, taxRateBps: 1800 }));
    expect(starter.entitlements.limits).toEqual({ websites: 1, team_members: 3, ai_agents: 1 });
    expect(res.body.data.plans[3]).toMatchObject({ key: 'enterprise', isCustom: true, prices: [] });
  });

  it('viewers can see the access state but not billing details or actions', async () => {
    expect((await api(app, viewerToken).get(`${B()}/state`)).status).toBe(200);
    for (const path of ['subscription', 'invoices', 'payments']) {
      const res = await api(app, viewerToken).get(`${B()}/${path}`);
      expect(res.status, path).toBe(403);
    }
    const trial = await api(app, viewerToken).post(`${B()}/trial`, { planKey: 'growth' });
    expect(trial.status).toBe(403);
    expect(trial.body.error.code).toBe('MISSING_PERMISSION');
  });

  it('other tenants get 404 for everything', async () => {
    for (const path of ['state', 'plans', 'subscription', 'invoices']) {
      expect((await api(app, outsiderToken).get(`${B()}/${path}`)).status, path).toBe(404);
    }
    expect((await api(app, outsiderToken).post(`${B()}/checkout`, { planKey: 'starter', interval: 'month' })).status).toBe(404);
  });
});

describe('trial → paid', () => {
  let checkoutSub: string;

  it('the owner starts a 14-day trial, which unlocks the plan', async () => {
    const res = await api(app, ownerToken).post(`${B()}/trial`, { planKey: 'growth' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'trialing', plan: { key: 'growth' }, price: null });
    const state = (await api(app, ownerToken).get(`${B()}/state`)).body.data;
    expect(state).toMatchObject({ state: 'trialing', hasAccess: true, trialEligible: false });
    expect(state.features.crm_advanced).toBe(true);
    const invite = await api(app, ownerToken).post(`/organizations/${orgId}/invitations`, { email: 'trial@billing.test', role: 'viewer' });
    expect(invite.status).toBe(201);
  });

  it('a second trial is refused', async () => {
    const res = await api(app, adminToken).post(`${B()}/trial`, { planKey: 'starter' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TRIAL_ALREADY_USED');
  });

  it('starting checkout does NOT grant anything by itself', async () => {
    const res = await api(app, adminToken).post(`${B()}/checkout`, { planKey: 'starter', interval: 'month' });
    expect(res.status).toBe(201);
    expect(res.body.data.kind).toBe('mock');
    checkoutSub = res.body.data.subscriptionId;
    const state = (await api(app, ownerToken).get(`${B()}/state`)).body.data;
    expect(state).toMatchObject({ state: 'trialing', plan: { key: 'growth' } });
  });

  it('a simulated failed payment leaves the trial in place', async () => {
    const res = await api(app, ownerToken).post(`${B()}/mock/checkouts/${checkoutSub}/complete`, { outcome: 'failure' });
    expect(res.status).toBe(204);
    expect((await api(app, ownerToken).get(`${B()}/state`)).body.data.state).toBe('trialing');
    const payments = (await api(app, ownerToken).get(`${B()}/payments`)).body.data;
    expect(payments).toEqual([expect.objectContaining({ status: 'failed', provider: 'mock', environment: 'mock', amountMinor: 249_900 })]);
  });

  it('a simulated successful payment activates the plan and issues a GST invoice', async () => {
    const res = await api(app, ownerToken).post(`${B()}/mock/checkouts/${checkoutSub}/complete`, { outcome: 'success' });
    expect(res.status).toBe(204);
    const sub = (await api(app, ownerToken).get(`${B()}/subscription`)).body.data;
    expect(sub.subscription).toMatchObject({ id: checkoutSub, status: 'active', plan: { key: 'starter' }, provider: 'mock', cancelAtPeriodEnd: false });
    expect(sub.events.map((e: { eventType: string }) => e.eventType)).toEqual(
      expect.arrayContaining(['activated', 'checkout_payment_failed', 'checkout_started']),
    );
    const invoices = (await api(app, ownerToken).get(`${B()}/invoices`)).body.data;
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      status: 'paid',
      currency: 'INR',
      totalMinor: 249_900,
      taxMinor: 38_120,
      subtotalMinor: 211_780,
      taxRateBps: 1800,
      environment: 'mock',
      billingSnapshot: { organizationName: 'Billing Co', countryCode: 'IN' },
    });
    expect(invoices[0].number).toMatch(/^TEST-\d{4}-\d{6}$/);
    const one = await api(app, ownerToken).get(`${B()}/invoices/${invoices[0].id}`);
    expect(one.body.data.lineItems[0].description).toContain('Starter plan');
    // The trial was superseded, not left running alongside.
    const { rows } = await db.query<{ status: string }>(`select status from public.subscriptions where organization_id = $1 and trial_started_at is not null`, [orgId]);
    expect(rows[0]?.status).toBe('canceled');
  });

  it('the same checkout cannot be completed twice, and a second checkout is refused', async () => {
    expect((await api(app, ownerToken).post(`${B()}/mock/checkouts/${checkoutSub}/complete`, { outcome: 'success' })).status).toBe(404);
    const again = await api(app, ownerToken).post(`${B()}/checkout`, { planKey: 'growth', interval: 'month' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SUBSCRIPTION_EXISTS');
  });

  it('enforces the Starter seat limit (3 incl. pending invitations)', async () => {
    const res = await api(app, ownerToken).post(`/organizations/${orgId}/invitations`, { email: 'fourth@billing.test', role: 'viewer' });
    expect(res.status).toBe(402);
    expect(res.body.error).toMatchObject({ code: 'PLAN_LIMIT_REACHED', details: { limit: 'team_members', max: 3 } });
  });
});

describe('plan changes, renewals and failures', () => {
  it('upgrades immediately with a prorated charge', async () => {
    const res = await api(app, ownerToken).post(`${B()}/change-plan`, { planKey: 'growth', interval: 'month' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ effective: 'immediate', subscription: { plan: { key: 'growth' }, pendingChange: null } });
    const invoices = (await api(app, ownerToken).get(`${B()}/invoices`)).body.data;
    expect(invoices).toHaveLength(2);
    expect(invoices[0].description).toContain('prorated');
    expect(invoices[0].totalMinor).toBeGreaterThan(0);
    expect(invoices[0].totalMinor).toBeLessThanOrEqual(699_900 - 249_900);
    // Upgrading lifted the seat limit to 10.
    expect((await api(app, ownerToken).post(`/organizations/${orgId}/invitations`, { email: 'fourth@billing.test', role: 'viewer' })).status).toBe(201);
  });

  it('downgrades are scheduled for the next renewal and can be withdrawn', async () => {
    const res = await api(app, ownerToken).post(`${B()}/change-plan`, { planKey: 'starter', interval: 'month' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      effective: 'scheduled',
      subscription: { plan: { key: 'growth' }, pendingChange: { plan: { key: 'starter' } } },
    });
    const undo = await api(app, ownerToken).delete(`${B()}/scheduled-change`);
    expect(undo.status).toBe(200);
    expect(undo.body.data.pendingChange).toBeNull();
    expect((await api(app, ownerToken).delete(`${B()}/scheduled-change`)).body.error.code).toBe('NO_SCHEDULED_CHANGE');
    await api(app, ownerToken).post(`${B()}/change-plan`, { planKey: 'starter', interval: 'month' });
  });

  it('renewal applies the scheduled downgrade and advances the period', async () => {
    const before = (await api(app, ownerToken).get(`${B()}/subscription`)).body.data.subscription;
    const res = await api(app, ownerToken).post(`${B()}/mock/renewal`, { outcome: 'success' });
    expect(res.status).toBe(204);
    const after = (await api(app, ownerToken).get(`${B()}/subscription`)).body.data;
    expect(after.subscription).toMatchObject({ status: 'active', plan: { key: 'starter' }, pendingChange: null });
    expect(new Date(after.subscription.currentPeriodEnd).getTime()).toBeGreaterThan(new Date(before.currentPeriodEnd).getTime());
    expect(after.events.slice(0, 2).map((e: { eventType: string }) => e.eventType)).toEqual(['renewed', 'plan_changed']);
    const [latest] = (await api(app, ownerToken).get(`${B()}/invoices`)).body.data;
    expect(latest.totalMinor).toBe(249_900);
  });

  it('a failed renewal starts the grace period; access continues until it ends', async () => {
    await api(app, ownerToken).post(`${B()}/mock/renewal`, { outcome: 'failure' });
    const state = (await api(app, viewerToken).get(`${B()}/state`)).body.data;
    expect(state).toMatchObject({ state: 'grace', hasAccess: true, subscription: { status: 'past_due' } });
    const graceDays = (new Date(state.subscription.graceEndsAt).getTime() - Date.now()) / 86_400_000;
    expect(graceDays).toBeGreaterThan(6.9);
    expect(graceDays).toBeLessThanOrEqual(7);
    expect((await api(app, ownerToken).post(`${B()}/change-plan`, { planKey: 'growth', interval: 'month' })).body.error.code).toBe(
      'INVALID_SUBSCRIPTION_STATE',
    );
  });

  it('a successful retry recovers the subscription', async () => {
    await api(app, ownerToken).post(`${B()}/mock/renewal`, { outcome: 'success' });
    const sub = (await api(app, ownerToken).get(`${B()}/subscription`)).body.data;
    expect(sub.subscription).toMatchObject({ status: 'active', graceEndsAt: null });
    expect(sub.events[0].eventType).toBe('payment_recovered');
  });

  it('pausing is off unless enabled', async () => {
    const res = await api(app, ownerToken).post(`${B()}/pause`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PAUSE_NOT_ENABLED');
  });

  it('cancels at period end, blocks plan changes meanwhile, and can be resumed', async () => {
    const res = await api(app, ownerToken).post(`${B()}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect((await api(app, ownerToken).get(`${B()}/state`)).body.data.hasAccess).toBe(true);
    expect((await api(app, ownerToken).post(`${B()}/change-plan`, { planKey: 'growth', interval: 'month' })).body.error.code).toBe(
      'CANCELLATION_SCHEDULED',
    );
    const resumed = await api(app, ownerToken).post(`${B()}/resume`);
    expect(resumed.body.data.cancelAtPeriodEnd).toBe(false);
  });

  it('every lifecycle step is in the audit log, attributed to the acting user', async () => {
    const { rows } = await db.query<{ action: string; actor_user_id: string | null }>(
      `select action, actor_user_id from public.audit_logs where organization_id = $1 and action like 'subscription.%' order by created_at`,
      [orgId],
    );
    const actions = rows.map((r) => r.action);
    for (const a of ['subscription.trial_started', 'subscription.checkout_started', 'subscription.activated', 'subscription.plan_changed', 'subscription.renewed', 'subscription.payment_failed', 'subscription.cancel_scheduled']) {
      expect(actions, a).toContain(a);
    }
    expect(rows.find((r) => r.action === 'subscription.cancel_scheduled')?.actor_user_id).toBe(owner.id);
    expect(rows.find((r) => r.action === 'subscription.checkout_started')?.actor_user_id).toBe(admin.id);
  });
});

describe('expired and misconfigured organizations', () => {
  it('expired organizations keep billing access and can renew, but lose features', async () => {
    const user = await createTestUser(db);
    const token = await tokenFor(user);
    const org = (await api(app, token).post('/organizations', { name: 'Expired Co', countryCode: 'IN' })).body.data.organization.id;
    await api(app, token).post(`/organizations/${org}/billing/trial`, { planKey: 'starter' });
    await db.query(`update public.subscriptions set trial_ends_at = now() - interval '1 hour' where organization_id = $1`, [org]);
    const state = (await api(app, token).get(`/organizations/${org}/billing/state`)).body.data;
    expect(state).toMatchObject({ state: 'expired', hasAccess: false });
    expect((await api(app, token).post(`/organizations/${org}/invitations`, { email: 'x@expired.test', role: 'viewer' })).status).toBe(402);
    expect((await api(app, token).get(`/organizations/${org}/billing/subscription`)).status).toBe(200);
    expect((await api(app, token).get(`/organizations/${org}/members`)).status).toBe(200);
    expect((await api(app, token).post(`/organizations/${org}/billing/checkout`, { planKey: 'starter', interval: 'year' })).status).toBe(201);
  });

  it('checkout requires a country (it decides currency and provider)', async () => {
    const user = await createTestUser(db);
    const token = await tokenFor(user);
    const org = (await api(app, token).post('/organizations', { name: 'Nowhere Co' })).body.data.organization.id;
    const res = await api(app, token).post(`/organizations/${org}/billing/checkout`, { planKey: 'starter', interval: 'month' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('COUNTRY_REQUIRED');
    expect((await api(app, token).get(`/organizations/${org}/billing/plans`)).body.data.region).toBeNull();
  });

  it('international organizations are priced in USD', async () => {
    const user = await createTestUser(db);
    const token = await tokenFor(user);
    const org = (await api(app, token).post('/organizations', { name: 'Global Co', countryCode: 'US' })).body.data.organization.id;
    expect((await api(app, token).get(`/organizations/${org}/billing/plans`)).body.data.region).toEqual({ currency: 'USD', provider: 'mock' });
    const checkout = await api(app, token).post(`/organizations/${org}/billing/checkout`, { planKey: 'growth', interval: 'month' });
    await api(app, token).post(`/organizations/${org}/billing/mock/checkouts/${checkout.body.data.subscriptionId}/complete`, { outcome: 'success' });
    const [invoice] = (await api(app, token).get(`/organizations/${org}/billing/invoices`)).body.data;
    expect(invoice).toMatchObject({ currency: 'USD', totalMinor: 7_900, taxMinor: 0 });
  });

  it('custom (Enterprise) plans cannot be bought self-serve', async () => {
    const user = await createTestUser(db);
    const token = await tokenFor(user);
    const org = (await api(app, token).post('/organizations', { name: 'Big Co', countryCode: 'IN' })).body.data.organization.id;
    const res = await api(app, token).post(`/organizations/${org}/billing/checkout`, { planKey: 'enterprise', interval: 'month' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PRICE_NOT_AVAILABLE');
  });

  it('outside mock mode: simulation endpoints do not exist and unconfigured providers are refused', async () => {
    const sandboxApp = buildTestApp(db, { billing: { ...testConfig().billing, mode: 'sandbox' } });
    const user = await createTestUser(db);
    const token = await tokenFor(user);
    const org = (await api(sandboxApp, token).post('/organizations', { name: 'Sandbox Co', countryCode: 'IN' })).body.data.organization.id;
    const checkout = await api(sandboxApp, token).post(`/organizations/${org}/billing/checkout`, { planKey: 'starter', interval: 'month' });
    expect(checkout.status).toBe(503);
    expect(checkout.body.error.code).toBe('PAYMENT_PROVIDER_NOT_CONFIGURED');
    const sim = await api(sandboxApp, token).post(`/organizations/${org}/billing/mock/renewal`, { outcome: 'success' });
    expect(sim.status).toBe(404);
    expect(sim.body.error.code).toBe('MOCK_MODE_ONLY');
    expect((await api(sandboxApp).get('/health')).body.data.billingMode).toBe('sandbox');
  });
});

describe('Superadmin catalog management and refunds', () => {
  let staff: TestUser;
  let staffToken: string;

  beforeAll(async () => {
    staff = await createTestUser(db, { email: 'staff@voxlead.test' });
    await db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
    staffToken = await tokenFor(staff);
  });

  it('is closed to customers, even organization owners', async () => {
    const res = await api(app, ownerToken).get('/admin/billing/plans');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SUPERADMIN_REQUIRED');
    expect((await api(app, ownerToken).post('/admin/billing/plans', { key: 'free', name: 'Free' })).status).toBe(403);
  });

  it('a new price applies to new checkouts; existing subscribers keep theirs', async () => {
    const plans = (await api(app, staffToken).get('/admin/billing/plans')).body.data.plans;
    const starter = plans.find((p: { key: string }) => p.key === 'starter');
    const res = await api(app, staffToken).post(`/admin/billing/plans/${starter.id}/prices`, {
      interval: 'month',
      currency: 'INR',
      amountMinor: 299_900,
      taxRateBps: 1800,
    });
    expect(res.status).toBe(201);
    const monthlyInr = res.body.data.prices.filter((p: { interval: string; currency: string }) => p.interval === 'month' && p.currency === 'INR');
    expect(monthlyInr.map((p: { amountMinor: number; status: string }) => [p.amountMinor, p.status])).toEqual([
      [249_900, 'archived'],
      [299_900, 'active'],
    ]);
    const sub = (await api(app, ownerToken).get(`${B()}/subscription`)).body.data.subscription;
    expect(sub.price.amountMinor).toBe(249_900);
    const catalog = (await api(app, ownerToken).get(`${B()}/plans`)).body.data.plans[0];
    expect(catalog.prices.find((p: { interval: string; currency: string }) => p.interval === 'month' && p.currency === 'INR').amountMinor).toBe(299_900);
  });

  it('can change entitlements and archive plans', async () => {
    const plans = (await api(app, staffToken).get('/admin/billing/plans')).body.data.plans;
    const growth = plans.find((p: { key: string }) => p.key === 'growth');
    const res = await api(app, staffToken).put(`/admin/billing/plans/${growth.id}/entitlements`, {
      features: { api_access: true },
      limits: { websites: 7, ai_agents: null },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.entitlements.features.api_access).toBe(true);
    expect(res.body.data.entitlements.limits).toMatchObject({ websites: 7, ai_agents: null });
    const archived = await api(app, staffToken).patch(`/admin/billing/plans/${growth.id}`, { status: 'archived' });
    expect(archived.body.data.status).toBe('archived');
    const publicPlans = (await api(app, ownerToken).get(`${B()}/plans`)).body.data.plans.map((p: { key: string }) => p.key);
    expect(publicPlans).not.toContain('growth');
    await api(app, staffToken).patch(`/admin/billing/plans/${growth.id}`, { status: 'active' });
  });

  it('refunds a payment partially, then rejects over-refunds', async () => {
    const payments = (await api(app, ownerToken).get(`${B()}/payments`)).body.data;
    const paid = payments.find((p: { status: string; amountMinor: number }) => p.status === 'succeeded' && p.amountMinor === 249_900);
    const res = await api(app, staffToken).post(`/admin/billing/payments/${paid.id}/refunds`, { amountMinor: 100_000, reason: 'Goodwill credit' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ amountMinor: 100_000, status: 'processed' });
    const after = (await api(app, ownerToken).get(`${B()}/payments`)).body.data.find((p: { id: string }) => p.id === paid.id);
    expect(after).toMatchObject({ status: 'partially_refunded', amountRefundedMinor: 100_000 });
    const over = await api(app, staffToken).post(`/admin/billing/payments/${paid.id}/refunds`, { amountMinor: 200_000, reason: 'Too much' });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('REFUND_EXCEEDS_PAYMENT');
    expect((await api(app, ownerToken).post(`/admin/billing/payments/${paid.id}/refunds`, { reason: 'Nope' })).status).toBe(403);
  });

  it('lists subscriptions and webhook events across tenants', async () => {
    const subs = await api(app, staffToken).get('/admin/billing/subscriptions?status=active');
    expect(subs.status).toBe(200);
    expect(subs.body.data.length).toBeGreaterThan(0);
    expect(subs.body.data.every((s: { status: string }) => s.status === 'active')).toBe(true);
    const events = await api(app, staffToken).get('/admin/billing/payment-events');
    expect(events.body.data.some((e: { eventType: string }) => e.eventType === 'mock.checkout.success')).toBe(true);
  });
});
