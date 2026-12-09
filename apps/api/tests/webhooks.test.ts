/**
 * Razorpay and Stripe in sandbox mode, end to end through the HTTP API, with the
 * REAL adapter classes and a stubbed network (no requests leave the machine).
 * Payment state changes only through signed webhooks.
 */
import type { Database } from '@voxlead/database';
import { createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RazorpayBillingProvider } from '../src/billing/providers/razorpay.js';
import { StripeBillingProvider } from '../src/billing/providers/stripe.js';
import { hmacSha256Hex, signStripePayload } from '../src/billing/signatures.js';
import { api, fakeFetch, setupTestApp, testConfig, tokenFor, type RecordedCall } from './helpers.js';

const RZP_WEBHOOK_SECRET = 'rzp_webhook_secret_for_tests';
const STRIPE_WEBHOOK_SECRET = 'whsec_stripe_secret_for_tests';
const RZP_KEY_SECRET = 'rzp_key_secret_never_exposed';
const STRIPE_SECRET_KEY = 'sk_test_secret_never_exposed';

let app: Express;
let db: Database;
let owner: TestUser;
let ownerToken: string;
const calls: RecordedCall[] = [];
let stripeShouldFail = false;

const now = () => Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const { fetch } = fakeFetch(
    {
      'POST /v1/plans': { id: 'plan_rzp_starter' },
      'POST /v1/subscriptions': (body: string) => ({ id: `sub_rzp_${JSON.parse(body).notes.voxlead_subscription_id.slice(0, 8)}` }),
      'POST /v1/subscriptions/sub_rzp_cancel/cancel': {},
      'POST /v1/prices': { id: 'price_stripe_1' },
      'POST /v1/checkout/sessions': () =>
        stripeShouldFail
          ? new Response(JSON.stringify({ error: { message: `bad key ${STRIPE_SECRET_KEY}` } }), { status: 500 })
          : { id: `cs_${calls.length}`, url: 'https://checkout.stripe.test/session' },
      'GET /v1/subscriptions/sub_stripe_1': { id: 'sub_stripe_1', items: { data: [{ id: 'si_1' }] } },
      'POST /v1/subscriptions/sub_stripe_1': {},
    },
    calls,
  );
  const billing = { ...testConfig().billing, mode: 'sandbox' as const };
  ({ app, db } = await setupTestApp(
    { billing },
    {
      billingProviders: {
        razorpay: new RazorpayBillingProvider({ keyId: 'rzp_test_PUBLICKEY', keySecret: RZP_KEY_SECRET, webhookSecret: RZP_WEBHOOK_SECRET }, fetch),
        stripe: new StripeBillingProvider({ secretKey: STRIPE_SECRET_KEY, webhookSecret: STRIPE_WEBHOOK_SECRET }, fetch),
      },
    },
  ));
  owner = await createTestUser(db, { email: 'owner@webhooks.test' });
  ownerToken = await tokenFor(owner);
});
afterAll(() => db.close());

async function newOrg(name: string, countryCode: string) {
  return (await api(app, ownerToken).post('/organizations', { name, countryCode })).body.data.organization.id as string;
}

function razorpayWebhook(body: object, opts: { eventId: string; secret?: string }) {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/api/v1/webhooks/razorpay')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', opts.eventId)
    .set('X-Razorpay-Signature', hmacSha256Hex(opts.secret ?? RZP_WEBHOOK_SECRET, raw))
    .send(raw);
}

function stripeWebhook(body: object, secret = STRIPE_WEBHOOK_SECRET) {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/api/v1/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', signStripePayload(raw, secret))
    .send(raw);
}

const count = async (sql: string, params: unknown[]) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);

describe('Razorpay (India)', () => {
  let orgId: string;
  let voxSubId: string;
  let rzpSubId: string;
  const charged = (paymentId: string, start: number, end: number) => ({
    entity: 'event',
    event: 'subscription.charged',
    payload: {
      subscription: { entity: { id: rzpSubId, status: 'active', current_start: start, current_end: end, notes: { voxlead_subscription_id: voxSubId } } },
      payment: { entity: { id: paymentId, amount: 249_900, currency: 'INR', method: 'upi', status: 'captured', created_at: start } },
    },
  });

  beforeAll(async () => {
    orgId = await newOrg('Razorpay Co', 'IN');
  });

  it('checkout creates a Razorpay plan + subscription and returns only public data', async () => {
    const res = await api(app, ownerToken).post(`/organizations/${orgId}/billing/checkout`, { planKey: 'starter', interval: 'month' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'razorpay', razorpay: { keyId: 'rzp_test_PUBLICKEY', name: 'AI Call Sathi', prefillEmail: 'owner@webhooks.test' } });
    voxSubId = res.body.data.subscriptionId;
    rzpSubId = res.body.data.razorpay.subscriptionId;
    expect(JSON.stringify(res.body)).not.toContain(RZP_KEY_SECRET);
    const sub = calls.find((c) => c.url === '/v1/subscriptions');
    expect(JSON.parse(sub!.body)).toMatchObject({ plan_id: 'plan_rzp_starter', total_count: 120, notes: { voxlead_subscription_id: voxSubId, organization_id: orgId } });
  });

  it('reuses the provider plan for later checkouts in the same environment', async () => {
    const other = await newOrg('Razorpay Two', 'IN');
    await api(app, ownerToken).post(`/organizations/${other}/billing/checkout`, { planKey: 'starter', interval: 'month' });
    expect(calls.filter((c) => c.url === '/v1/plans')).toHaveLength(1);
  });

  it('rejects webhooks with a bad signature and stores nothing', async () => {
    const res = await razorpayWebhook(charged('pay_forged', now(), now() + 2_592_000), { eventId: 'evt_forged', secret: 'wrong-secret' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect(await count(`select count(*) n from public.payment_events where event_id = 'evt_forged'`, [])).toBe(0);
    expect((await api(app, ownerToken).get(`/organizations/${orgId}/billing/state`)).body.data.state).toBe('none');
  });

  it('rejects unsigned webhooks', async () => {
    const res = await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').send('{"event":"subscription.charged"}');
    expect(res.status).toBe(400);
  });

  it('a signed subscription.charged activates the subscription and issues an invoice', async () => {
    const start = now();
    const res = await razorpayWebhook(charged('pay_1', start, start + 2_592_000), { eventId: 'evt_rzp_1' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: true, duplicate: false });
    const state = (await api(app, ownerToken).get(`/organizations/${orgId}/billing/state`)).body.data;
    expect(state).toMatchObject({ state: 'active', plan: { key: 'starter' } });
    const sub = (await api(app, ownerToken).get(`/organizations/${orgId}/billing/subscription`)).body.data.subscription;
    expect(sub).toMatchObject({ provider: 'razorpay', environment: 'sandbox', currentPeriodEnd: new Date((start + 2_592_000) * 1000).toISOString() });
    const invoices = (await api(app, ownerToken).get(`/organizations/${orgId}/billing/invoices`)).body.data;
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ provider: 'razorpay', environment: 'sandbox', totalMinor: 249_900, taxMinor: 38_120 });
    expect(invoices[0].number).toMatch(/^TEST-/);
  });

  it('replayed events are acknowledged but processed only once', async () => {
    const start = now();
    const res = await razorpayWebhook(charged('pay_1', start, start + 2_592_000), { eventId: 'evt_rzp_1' });
    expect(res.status).toBe(200);
    expect(res.body.data.duplicate).toBe(true);
    // Same payment under a different event id is also not double-counted.
    await razorpayWebhook(charged('pay_1', start, start + 2_592_000), { eventId: 'evt_rzp_1b' });
    expect(await count(`select count(*) n from public.invoices where organization_id = $1`, [orgId])).toBe(1);
    expect(await count(`select count(*) n from public.subscription_payments where organization_id = $1`, [orgId])).toBe(1);
  });

  it('halted → past_due with grace; the next charge recovers it', async () => {
    await razorpayWebhook(
      { event: 'subscription.halted', payload: { subscription: { entity: { id: rzpSubId, notes: {} } } } },
      { eventId: 'evt_rzp_halted' },
    );
    expect((await api(app, ownerToken).get(`/organizations/${orgId}/billing/state`)).body.data).toMatchObject({ state: 'grace', hasAccess: true });
    const start = now() + 2_592_000;
    await razorpayWebhook(charged('pay_2', start, start + 2_592_000), { eventId: 'evt_rzp_2' });
    const sub = (await api(app, ownerToken).get(`/organizations/${orgId}/billing/subscription`)).body.data;
    expect(sub.subscription.status).toBe('active');
    expect(sub.events[0].eventType).toBe('payment_recovered');
  });

  it('cancellation from Razorpay ends the subscription but keeps the data', async () => {
    await razorpayWebhook(
      { event: 'subscription.cancelled', payload: { subscription: { entity: { id: rzpSubId, notes: {} } } } },
      { eventId: 'evt_rzp_cancel' },
    );
    expect((await api(app, ownerToken).get(`/organizations/${orgId}/billing/state`)).body.data).toMatchObject({ state: 'expired', hasAccess: false });
    expect((await api(app, ownerToken).get(`/organizations/${orgId}/billing/invoices`)).body.data).toHaveLength(2);
  });

  it('events for unknown subscriptions are recorded as ignored (200, so the provider stops retrying)', async () => {
    const res = await razorpayWebhook(
      { event: 'subscription.charged', payload: { subscription: { entity: { id: 'sub_unknown', notes: {} } }, payment: { entity: { id: 'pay_x', amount: 1 } } } },
      { eventId: 'evt_rzp_unknown' },
    );
    expect(res.status).toBe(200);
    const { rows } = await db.query<{ status: string }>(`select status from public.payment_events where event_id = 'evt_rzp_unknown'`);
    expect(rows[0]?.status).toBe('ignored');
  });
});

describe('Stripe (international)', () => {
  let orgId: string;
  let voxSubId: string;
  const invoicePaid = (id: string, sub: string, metaSubId: string, amount: number, reason = 'subscription_create') => ({
    id: `evt_${id}`,
    type: 'invoice.paid',
    data: {
      object: {
        id,
        subscription: sub,
        customer: 'cus_1',
        payment_intent: `pi_${id}`,
        amount_paid: amount,
        currency: 'usd',
        billing_reason: reason,
        subscription_details: { metadata: { voxlead_subscription_id: metaSubId } },
        status_transitions: { paid_at: now() },
        lines: { data: [{ period: { start: now(), end: now() + 2_592_000 } }] },
      },
    },
  });

  beforeAll(async () => {
    orgId = await newOrg('Stripe Co', 'US');
  });

  it('a provider error is reported safely and leaves no open checkout', async () => {
    stripeShouldFail = true;
    const res = await api(app, ownerToken).post(`/organizations/${orgId}/billing/checkout`, { planKey: 'growth', interval: 'month' });
    stripeShouldFail = false;
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_PROVIDER_ERROR');
    expect(JSON.stringify(res.body)).not.toContain(STRIPE_SECRET_KEY);
    expect(await count(`select count(*) n from public.subscriptions where organization_id = $1 and status = 'incomplete'`, [orgId])).toBe(0);
  });

  it('checkout returns a Stripe-hosted URL', async () => {
    const res = await api(app, ownerToken).post(`/organizations/${orgId}/billing/checkout`, { planKey: 'growth', interval: 'month' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'stripe', url: 'https://checkout.stripe.test/session' });
    voxSubId = res.body.data.subscriptionId;
    const session = calls.filter((c) => c.url === '/v1/checkout/sessions').at(-1)!;
    const form = new URLSearchParams(session.body);
    expect(form.get('mode')).toBe('subscription');
    expect(form.get('line_items[0][price]')).toBe('price_stripe_1');
    expect(form.get('subscription_data[metadata][voxlead_subscription_id]')).toBe(voxSubId);
    expect(form.get('success_url')).toBe(`http://app.test/o/${orgId}/subscription?checkout=success`);
  });

  it('invoice.paid arriving before checkout.session.completed still activates (out-of-order delivery)', async () => {
    const res = await stripeWebhook(invoicePaid('in_1', 'sub_stripe_1', voxSubId, 7_900));
    expect(res.status).toBe(200);
    const sub = (await api(app, ownerToken).get(`/organizations/${orgId}/billing/subscription`)).body.data.subscription;
    expect(sub).toMatchObject({ status: 'active', provider: 'stripe', plan: { key: 'growth' } });
    const done = await stripeWebhook({ id: 'evt_cs', type: 'checkout.session.completed', data: { object: { id: 'cs_x', subscription: 'sub_stripe_1', metadata: { voxlead_subscription_id: voxSubId } } } });
    expect(done.status).toBe(200);
  });

  it('metadata cannot be used to hijack an already-linked subscription', async () => {
    await stripeWebhook(invoicePaid('in_evil', 'sub_attacker', voxSubId, 1));
    expect(await count(`select count(*) n from public.invoices where organization_id = $1`, [orgId])).toBe(1);
    const { rows } = await db.query<{ status: string }>(`select status from public.payment_events where event_id = 'evt_in_evil'`);
    expect(rows[0]?.status).toBe('ignored');
  });

  it('rejects signatures made with the wrong secret', async () => {
    const res = await stripeWebhook(invoicePaid('in_2', 'sub_stripe_1', voxSubId, 7_900), 'whsec_wrong');
    expect(res.status).toBe(400);
  });

  it('upgrades call Stripe with immediate proration; the proration invoice arrives by webhook', async () => {
    const res = await api(app, ownerToken).post(`/organizations/${orgId}/billing/change-plan`, { planKey: 'business', interval: 'month' });
    expect(res.status).toBe(200);
    expect(res.body.data.effective).toBe('immediate');
    const update = calls.filter((c) => c.method === 'POST' && c.url === '/v1/subscriptions/sub_stripe_1').at(-1)!;
    const form = new URLSearchParams(update.body);
    expect(form.get('proration_behavior')).toBe('always_invoice');
    expect(form.get('items[0][id]')).toBe('si_1');
    // No local charge is invented for real providers.
    expect(await count(`select count(*) n from public.invoices where organization_id = $1`, [orgId])).toBe(1);
    await stripeWebhook(invoicePaid('in_pro', 'sub_stripe_1', voxSubId, 5_000, 'subscription_update'));
    const [latest] = (await api(app, ownerToken).get(`/organizations/${orgId}/billing/invoices`)).body.data;
    expect(latest).toMatchObject({ totalMinor: 5_000, periodStart: null });
    expect(latest.description).toContain('prorated');
  });

  it('downgrades are sent with no proration (new price from the next invoice)', async () => {
    const res = await api(app, ownerToken).post(`/organizations/${orgId}/billing/change-plan`, { planKey: 'starter', interval: 'month' });
    expect(res.body.data.effective).toBe('scheduled');
    const update = calls.filter((c) => c.method === 'POST' && c.url === '/v1/subscriptions/sub_stripe_1').at(-1)!;
    expect(new URLSearchParams(update.body).get('proration_behavior')).toBe('none');
  });

  it('cancel and resume map to cancel_at_period_end', async () => {
    await api(app, ownerToken).post(`/organizations/${orgId}/billing/cancel`);
    let update = calls.filter((c) => c.url === '/v1/subscriptions/sub_stripe_1' && c.method === 'POST').at(-1)!;
    expect(new URLSearchParams(update.body).get('cancel_at_period_end')).toBe('true');
    await api(app, ownerToken).post(`/organizations/${orgId}/billing/resume`);
    update = calls.filter((c) => c.url === '/v1/subscriptions/sub_stripe_1' && c.method === 'POST').at(-1)!;
    expect(new URLSearchParams(update.body).get('cancel_at_period_end')).toBe('false');
  });

  it('invoice.payment_failed → past_due; customer.subscription.deleted → canceled', async () => {
    await stripeWebhook({ id: 'evt_fail', type: 'invoice.payment_failed', data: { object: { id: 'in_f', subscription: 'sub_stripe_1', amount_due: 17_900, attempt_count: 1, currency: 'usd' } } });
    expect((await api(app, ownerToken).get(`/organizations/${orgId}/billing/state`)).body.data.state).toBe('grace');
    await stripeWebhook({ id: 'evt_del', type: 'customer.subscription.deleted', data: { object: { id: 'sub_stripe_1' } } });
    expect((await api(app, ownerToken).get(`/organizations/${orgId}/billing/state`)).body.data.state).toBe('expired');
  });
});

describe('webhook endpoints in mock mode', () => {
  it('are inactive (404) when no real provider is configured', async () => {
    const { app: mockApp, db: mockDb } = await setupTestApp();
    const res = await request(mockApp).post('/api/v1/webhooks/stripe').set('Content-Type', 'application/json').send('{}');
    expect(res.status).toBe(404);
    await mockDb.close();
  });
});
