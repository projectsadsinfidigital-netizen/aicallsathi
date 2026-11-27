import { describe, expect, it } from 'vitest';
import { addInterval, isImmediateChange, prorationFor, taxBreakdown } from '../src/billing/lifecycle.js';
import { RazorpayBillingProvider } from '../src/billing/providers/razorpay.js';
import { StripeBillingProvider, toStripeForm } from '../src/billing/providers/stripe.js';
import { hmacSha256Hex, signStripePayload, verifyRazorpayWebhook, verifyStripeWebhook } from '../src/billing/signatures.js';
import { loadConfig } from '../src/config.js';

const SECRET = 'whsec_test_secret';

describe('Razorpay webhook signatures', () => {
  const body = Buffer.from('{"event":"subscription.charged"}');
  const sig = hmacSha256Hex(SECRET, body);

  it('accepts the correct HMAC of the raw body', () => {
    expect(verifyRazorpayWebhook(body, sig, SECRET)).toBe(true);
  });
  it('rejects a tampered body, a wrong secret, a missing or malformed signature', () => {
    expect(verifyRazorpayWebhook(Buffer.from('{"event":"subscription.charged" }'), sig, SECRET)).toBe(false);
    expect(verifyRazorpayWebhook(body, sig, 'other')).toBe(false);
    expect(verifyRazorpayWebhook(body, undefined, SECRET)).toBe(false);
    expect(verifyRazorpayWebhook(body, 'zz' + sig.slice(2), SECRET)).toBe(false);
    expect(verifyRazorpayWebhook(body, sig.slice(0, 10), SECRET)).toBe(false);
  });
});

describe('Stripe webhook signatures', () => {
  const body = '{"id":"evt_1","type":"invoice.paid"}';
  const now = 1_800_000_000_000;
  const ts = now / 1000;

  it('accepts a valid signature within the tolerance window', () => {
    expect(verifyStripeWebhook(Buffer.from(body), signStripePayload(body, SECRET, ts), SECRET, now)).toBe(true);
  });
  it('accepts when any of several v1 signatures matches (secret rotation)', () => {
    const good = signStripePayload(body, SECRET, ts).split(',')[1];
    expect(verifyStripeWebhook(Buffer.from(body), `t=${ts},v1=${'0'.repeat(64)},${good}`, SECRET, now)).toBe(true);
  });
  it('rejects replays outside 5 minutes, tampering and wrong secrets', () => {
    expect(verifyStripeWebhook(Buffer.from(body), signStripePayload(body, SECRET, ts - 301), SECRET, now)).toBe(false);
    expect(verifyStripeWebhook(Buffer.from(body + ' '), signStripePayload(body, SECRET, ts), SECRET, now)).toBe(false);
    expect(verifyStripeWebhook(Buffer.from(body), signStripePayload(body, 'other', ts), SECRET, now)).toBe(false);
    expect(verifyStripeWebhook(Buffer.from(body), `t=${ts}`, SECRET, now)).toBe(false);
    expect(verifyStripeWebhook(Buffer.from(body), undefined, SECRET, now)).toBe(false);
  });
});

describe('billing arithmetic', () => {
  it('adds months with end-of-month clamping, and years', () => {
    expect(addInterval(new Date('2026-01-31T10:00:00Z'), 'month').toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addInterval(new Date('2028-01-31T10:00:00Z'), 'month').toISOString()).toBe('2028-02-29T10:00:00.000Z');
    expect(addInterval(new Date('2026-11-27T00:00:00Z'), 'month').toISOString()).toBe('2026-12-27T00:00:00.000Z');
    expect(addInterval(new Date('2028-02-29T00:00:00Z'), 'year').toISOString()).toBe('2029-02-28T00:00:00.000Z');
  });

  it('splits tax-inclusive totals (18% GST)', () => {
    expect(taxBreakdown(249_900, 1800)).toEqual({ subtotalMinor: 211_780, taxMinor: 38_120, totalMinor: 249_900 });
    expect(taxBreakdown(2_900, 0)).toEqual({ subtotalMinor: 2_900, taxMinor: 0, totalMinor: 2_900 });
  });

  it('upgrades are immediate; downgrades and cheaper cycles are scheduled', () => {
    const starter = { amountMinor: 249_900, currency: 'INR', interval: 'month' as const };
    const growth = { amountMinor: 699_900, currency: 'INR', interval: 'month' as const };
    const starterYear = { amountMinor: 2_499_000, currency: 'INR', interval: 'year' as const };
    expect(isImmediateChange(starter, growth)).toBe(true);
    expect(isImmediateChange(growth, starter)).toBe(false);
    expect(isImmediateChange(starter, starterYear)).toBe(true);
    expect(isImmediateChange(starterYear, starter)).toBe(false);
  });

  it('prorates same-interval upgrades over the remaining period', () => {
    const start = new Date('2026-11-01T00:00:00Z');
    const end = new Date('2026-12-01T00:00:00Z');
    const half = new Date('2026-11-16T00:00:00Z');
    const r = prorationFor({ amountMinor: 249_900, currency: 'INR', interval: 'month' }, { amountMinor: 699_900, currency: 'INR', interval: 'month' }, start, end, half);
    expect(r).toEqual({ amountDueMinor: 225_000, restartsPeriod: false });
  });

  it('interval changes credit unused time and restart the period', () => {
    const start = new Date('2026-11-01T00:00:00Z');
    const end = new Date('2026-12-01T00:00:00Z');
    const half = new Date('2026-11-16T00:00:00Z');
    const r = prorationFor({ amountMinor: 249_900, currency: 'INR', interval: 'month' }, { amountMinor: 2_499_000, currency: 'INR', interval: 'year' }, start, end, half);
    expect(r).toEqual({ amountDueMinor: 2_499_000 - 124_950, restartsPeriod: true });
  });
});

describe('Razorpay event parsing', () => {
  const provider = new RazorpayBillingProvider({ keyId: 'rzp_test_x', keySecret: 's', webhookSecret: SECRET });
  const parse = (body: object, eventId = 'evt_rzp_1') => provider.parseWebhook(Buffer.from(JSON.stringify(body)), { 'x-razorpay-event-id': eventId });
  const subscription = { id: 'sub_123', current_start: 1_800_000_000, current_end: 1_802_592_000, notes: { voxlead_subscription_id: 'v-1' }, customer_id: 'cust_1' };

  it('maps subscription.charged to a payment with the billing period', () => {
    const parsed = parse({
      event: 'subscription.charged',
      payload: {
        subscription: { entity: subscription },
        payment: { entity: { id: 'pay_1', amount: 249_900, currency: 'INR', method: 'upi', created_at: 1_800_000_100, invoice_id: 'inv_1' } },
      },
    });
    expect(parsed.eventId).toBe('evt_rzp_1');
    expect(parsed.events).toEqual([
      {
        type: 'payment.succeeded',
        ref: { providerSubscriptionId: 'sub_123', voxleadSubscriptionId: 'v-1', providerCustomerId: 'cust_1' },
        payment: expect.objectContaining({ providerPaymentId: 'pay_1', amountMinor: 249_900, currency: 'INR', method: 'upi' }),
        periodStart: new Date(1_800_000_000_000),
        periodEnd: new Date(1_802_592_000_000),
        providerInvoiceId: 'inv_1',
      },
    ]);
  });

  it('maps pending/halted to failures, cancellations, pauses and refunds; ignores others', () => {
    expect(parse({ event: 'subscription.halted', payload: { subscription: { entity: subscription } } }).events[0]?.type).toBe('payment.failed');
    expect(parse({ event: 'subscription.cancelled', payload: { subscription: { entity: subscription } } }).events[0]?.type).toBe('subscription.canceled');
    expect(parse({ event: 'subscription.paused', payload: { subscription: { entity: subscription } } }).events[0]?.type).toBe('subscription.paused');
    expect(
      parse({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 1000 } } } }).events,
    ).toEqual([{ type: 'refund.updated', providerPaymentId: 'pay_1', providerRefundId: 'rfnd_1', amountMinor: 1000, status: 'processed' }]);
    expect(parse({ event: 'order.paid', payload: {} }).events).toEqual([]);
  });

  it('derives a stable event id from the body when the header is missing', () => {
    const body = Buffer.from(JSON.stringify({ event: 'subscription.paused', payload: {} }));
    const a = provider.parseWebhook(body, {});
    const b = provider.parseWebhook(body, {});
    expect(a.eventId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(a.eventId).toBe(b.eventId);
  });
});

describe('Stripe event parsing', () => {
  const provider = new StripeBillingProvider({ secretKey: 'sk_test_x', webhookSecret: SECRET });
  const parse = (body: object) => provider.parseWebhook(Buffer.from(JSON.stringify(body)));
  const line = { lines: { data: [{ period: { start: 1_800_000_000, end: 1_802_592_000 } }] } };

  it('handles invoice.paid in the classic API shape', () => {
    const parsed = parse({
      id: 'evt_1',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1', subscription: 'sub_1', customer: 'cus_1', payment_intent: 'pi_1', amount_paid: 2900, currency: 'usd',
          billing_reason: 'subscription_cycle', subscription_details: { metadata: { voxlead_subscription_id: 'v-2' } },
          status_transitions: { paid_at: 1_800_000_100 }, ...line,
        },
      },
    });
    expect(parsed.events[0]).toMatchObject({
      type: 'payment.succeeded',
      ref: { providerSubscriptionId: 'sub_1', voxleadSubscriptionId: 'v-2' },
      payment: { providerPaymentId: 'pi_1', amountMinor: 2900, currency: 'USD' },
      providerInvoiceId: 'in_1',
      isProration: false,
    });
  });

  it('handles invoice.paid in the newer API shape (parent.subscription_details)', () => {
    const parsed = parse({
      id: 'evt_2',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_2', amount_paid: 2900, currency: 'usd', billing_reason: 'subscription_create',
          parent: { subscription_details: { subscription: 'sub_2', metadata: { voxlead_subscription_id: 'v-3' } } }, ...line,
        },
      },
    });
    expect(parsed.events[0]).toMatchObject({
      type: 'payment.succeeded',
      ref: { providerSubscriptionId: 'sub_2', voxleadSubscriptionId: 'v-3' },
      payment: { providerPaymentId: 'in_2' },
    });
  });

  it('marks proration invoices and ignores non-subscription invoices', () => {
    const proration = parse({ id: 'e', type: 'invoice.paid', data: { object: { id: 'in_3', subscription: 'sub_1', amount_paid: 500, currency: 'usd', billing_reason: 'subscription_update', ...line } } });
    expect(proration.events[0]).toMatchObject({ isProration: true, periodStart: null, periodEnd: null });
    expect(parse({ id: 'e2', type: 'invoice.paid', data: { object: { id: 'in_4', amount_paid: 500 } } }).events).toEqual([]);
  });

  it('maps failures, deletions, pauses and refunds', () => {
    expect(parse({ id: 'a', type: 'invoice.payment_failed', data: { object: { id: 'in_5', subscription: 'sub_1', amount_due: 2900, attempt_count: 2 } } }).events[0]).toMatchObject({
      type: 'payment.failed',
      payment: { providerPaymentId: 'in_5:2' },
    });
    expect(parse({ id: 'b', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } }).events[0]?.type).toBe('subscription.canceled');
    expect(parse({ id: 'c', type: 'customer.subscription.updated', data: { object: { id: 'sub_1', pause_collection: { behavior: 'void' } } } }).events[0]?.type).toBe('subscription.paused');
    expect(parse({ id: 'd', type: 'refund.updated', data: { object: { id: 're_1', payment_intent: 'pi_1', amount: 100, status: 'succeeded' } } }).events[0]).toMatchObject({
      type: 'refund.updated',
      status: 'processed',
    });
  });

  it('encodes nested form parameters', () => {
    expect(decodeURIComponent(toStripeForm({ a: 1, line_items: [{ price: 'p', quantity: 1 }], m: { k: 'v' }, n: null }).toString())).toBe(
      'a=1&line_items[0][price]=p&line_items[0][quantity]=1&m[k]=v&n=',
    );
  });
});

describe('billing configuration safety', () => {
  const base = { DATABASE_URL: 'postgres://x', SUPABASE_URL: 'http://s.test' };

  it('defaults to mock mode with no providers', () => {
    const c = loadConfig(base);
    expect(c.billing).toEqual({ mode: 'mock', graceDays: 7, allowPause: false });
  });

  it('refuses live keys in sandbox and test keys in live', () => {
    expect(() =>
      loadConfig({ ...base, BILLING_MODE: 'sandbox', STRIPE_SECRET_KEY: 'sk_live_abc', STRIPE_WEBHOOK_SECRET: 'whsec' }),
    ).toThrow(/sk_test_/);
    expect(() =>
      loadConfig({ ...base, BILLING_MODE: 'live', RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w' }),
    ).toThrow(/rzp_live_/);
  });

  it('enables only fully configured providers', () => {
    const c = loadConfig({ ...base, BILLING_MODE: 'sandbox', RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w', STRIPE_SECRET_KEY: 'sk_test_x' });
    expect(c.billing.razorpay?.keyId).toBe('rzp_test_abc');
    expect(c.billing.stripe).toBeUndefined();
  });
});
