import { verifyStripeWebhook } from '../signatures.js';
import {
  fromUnixSeconds,
  ProviderError,
  type BillingEvent,
  type BillingProvider,
  type CheckoutRequest,
  type CheckoutResult,
  type ParsedWebhook,
  type ProviderPrice,
  type ProviderSubscriptionRef,
  type SubscriptionRef,
} from './types.js';

const API_BASE = 'https://api.stripe.com/v1';
/** API version used for requests. Webhook payloads use the endpoint's configured version; both shapes are handled. */
export const STRIPE_API_VERSION = '2024-06-20';

export interface StripeCredentials {
  secretKey: string;
  webhookSecret: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Stripe fields may be an id string or an expanded object. */
const idOf = (v: unknown): string | null => str(v) ?? str(obj(v).id);

/** Encodes nested objects as Stripe form parameters: a[b][0][c]=v */
export function toStripeForm(params: Json, prefix = '', out = new URLSearchParams()): URLSearchParams {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (value === null) out.append(name, '');
    else if (Array.isArray(value)) value.forEach((item, i) => (item && typeof item === 'object' ? toStripeForm(item as Json, `${name}[${i}]`, out) : out.append(`${name}[${i}]`, String(item))));
    else if (typeof value === 'object') toStripeForm(value as Json, name, out);
    else out.append(name, String(value));
  }
  return out;
}

/**
 * Stripe Billing adapter (international, USD). Uses VoxLead's own Stripe
 * account; the secret key stays server-side. Customers pay on Stripe-hosted
 * Checkout; subscription state is taken only from signed webhooks.
 */
export class StripeBillingProvider implements BillingProvider {
  readonly key = 'stripe' as const;

  constructor(
    private readonly creds: StripeCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request<T = Json>(method: 'GET' | 'POST' | 'DELETE', path: string, params?: Json, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.creds.secretKey}`,
      'Stripe-Version': STRIPE_API_VERSION,
    };
    let url = `${API_BASE}${path}`;
    let body: string | undefined;
    if (params && method === 'GET') url += `?${toStripeForm(params).toString()}`;
    else if (params) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = toStripeForm(params).toString();
    }
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new ProviderError('stripe', 0, 'Stripe could not be reached.');
    }
    const payload = obj(await res.json().catch(() => ({})));
    if (!res.ok) {
      const error = obj(payload.error);
      throw new ProviderError('stripe', res.status, str(error.message) ?? `Stripe request failed (${res.status}).`, str(error.code) ?? undefined);
    }
    return payload as T;
  }

  async ensurePriceRef(price: ProviderPrice): Promise<string> {
    const created = await this.request<{ id: string }>(
      'POST',
      '/prices',
      {
        currency: price.currency.toLowerCase(),
        unit_amount: price.amountMinor,
        recurring: { interval: price.interval },
        product_data: { name: `AI Call Sathi ${price.planName}` },
        metadata: { voxlead_plan_price_id: price.id, voxlead_plan: price.planKey },
      },
      `voxlead-price-${price.id}`,
    );
    return created.id;
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    if (!req.priceRef) throw new ProviderError('stripe', 0, 'Missing Stripe price id.');
    const metadata = { voxlead_subscription_id: req.voxleadSubscriptionId, organization_id: req.organizationId };
    const session = await this.request<{ id: string; url: string }>(
      'POST',
      '/checkout/sessions',
      {
        mode: 'subscription',
        line_items: [{ price: req.priceRef, quantity: 1 }],
        success_url: req.successUrl,
        cancel_url: req.cancelUrl,
        client_reference_id: req.voxleadSubscriptionId,
        customer_email: req.customerEmail ?? undefined,
        metadata,
        subscription_data: { metadata },
      },
      `voxlead-checkout-${req.voxleadSubscriptionId}`,
    );
    return { providerCheckoutId: session.id, client: { kind: 'stripe', url: session.url } };
  }

  private async firstItemId(subId: string): Promise<string> {
    const sub = await this.request<Json>('GET', `/subscriptions/${encodeURIComponent(subId)}`);
    const item = obj((obj(sub.items).data as unknown[] | undefined)?.[0]);
    const itemId = str(item.id);
    if (!itemId) throw new ProviderError('stripe', 0, 'Stripe subscription has no items.');
    return itemId;
  }

  async changePrice(sub: ProviderSubscriptionRef, _price: ProviderPrice, priceRef: string | null, when: 'now' | 'period_end') {
    if (!priceRef) throw new ProviderError('stripe', 0, 'Missing Stripe price id.');
    const itemId = await this.firstItemId(sub.providerSubscriptionId);
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, {
      items: [{ id: itemId, price: priceRef }],
      // now: charge the prorated difference immediately; period_end: the new
      // price applies from the next invoice with no proration.
      proration_behavior: when === 'now' ? 'always_invoice' : 'none',
    });
  }

  async cancelAtPeriodEnd(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, { cancel_at_period_end: true });
  }

  async undoCancel(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, { cancel_at_period_end: false });
  }

  async pause(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, {
      pause_collection: { behavior: 'void' },
    });
  }

  async resume(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, { pause_collection: null });
  }

  async refund(providerPaymentId: string, amountMinor: number, _currency: string, reason: string) {
    let target: Json;
    if (providerPaymentId.startsWith('pi_')) target = { payment_intent: providerPaymentId };
    else if (providerPaymentId.startsWith('ch_')) target = { charge: providerPaymentId };
    else if (providerPaymentId.startsWith('in_')) {
      // Newer API versions: resolve the invoice's payment intent.
      const list = await this.request<Json>('GET', '/invoice_payments', { invoice: providerPaymentId, status: 'paid' });
      const pi = idOf(obj(obj((list.data as unknown[] | undefined)?.[0]).payment).payment_intent);
      if (!pi) throw new ProviderError('stripe', 0, 'Could not find the payment for this invoice.');
      target = { payment_intent: pi };
    } else throw new ProviderError('stripe', 0, 'Unrecognized Stripe payment id.');
    const refund = await this.request<{ id: string; status?: string }>('POST', '/refunds', {
      ...target,
      amount: amountMinor,
      metadata: { reason: reason.slice(0, 450) },
    });
    return { providerRefundId: refund.id, status: refund.status === 'succeeded' ? ('processed' as const) : ('pending' as const) };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): boolean {
    return verifyStripeWebhook(rawBody, headers['stripe-signature'], this.creds.webhookSecret);
  }

  parseWebhook(rawBody: Buffer): ParsedWebhook {
    const body = obj(JSON.parse(rawBody.toString('utf8')));
    const eventId = str(body.id) ?? 'unknown';
    const eventType = str(body.type) ?? 'unknown';
    const object = obj(obj(body.data).object);
    const events: BillingEvent[] = [];

    const invoiceRef = (): SubscriptionRef => {
      const parentDetails = obj(obj(object.parent).subscription_details);
      const details = obj(object.subscription_details);
      const metadata = obj(details.metadata ?? parentDetails.metadata);
      return {
        providerSubscriptionId: idOf(object.subscription) ?? idOf(parentDetails.subscription),
        voxleadSubscriptionId: str(metadata.voxlead_subscription_id),
        providerCustomerId: idOf(object.customer),
      };
    };

    switch (eventType) {
      case 'checkout.session.completed':
        events.push({
          type: 'subscription.linked',
          ref: {
            providerCheckoutId: str(object.id),
            providerSubscriptionId: idOf(object.subscription),
            providerCustomerId: idOf(object.customer),
            voxleadSubscriptionId: str(obj(object.metadata).voxlead_subscription_id) ?? str(object.client_reference_id),
          },
        });
        break;
      case 'invoice.paid': {
        const ref = invoiceRef();
        if (!ref.providerSubscriptionId) break; // not a subscription invoice
        const reason = str(object.billing_reason);
        const isProration = reason === 'subscription_update';
        const line = obj((obj(object.lines).data as unknown[] | undefined)?.[0]);
        const period = obj(line.period);
        const amount = num(object.amount_paid) ?? 0;
        if (amount > 0) {
          events.push({
            type: 'payment.succeeded',
            ref,
            isProration,
            providerInvoiceId: str(object.id),
            periodStart: isProration ? null : fromUnixSeconds(period.start),
            periodEnd: isProration ? null : fromUnixSeconds(period.end),
            payment: {
              providerPaymentId: idOf(object.payment_intent) ?? idOf(object.charge) ?? str(object.id) ?? eventId,
              amountMinor: amount,
              currency: (str(object.currency) ?? 'usd').toUpperCase(),
              paidAt: fromUnixSeconds(obj(object.status_transitions).paid_at),
            },
          });
        } else if (!isProration) {
          events.push({ type: 'subscription.activated', ref, periodStart: fromUnixSeconds(period.start), periodEnd: fromUnixSeconds(period.end) });
        }
        break;
      }
      case 'invoice.payment_failed': {
        const ref = invoiceRef();
        if (!ref.providerSubscriptionId) break;
        const lastError = obj(object.last_finalization_error);
        events.push({
          type: 'payment.failed',
          ref,
          payment: {
            providerPaymentId: idOf(object.payment_intent) ?? `${str(object.id)}:${num(object.attempt_count) ?? 0}`,
            amountMinor: num(object.amount_due) ?? 0,
            currency: (str(object.currency) ?? 'usd').toUpperCase(),
            failureCode: str(lastError.code),
            failureMessage: str(lastError.message),
          },
        });
        break;
      }
      case 'customer.subscription.deleted':
        events.push({ type: 'subscription.canceled', ref: { providerSubscriptionId: str(object.id), voxleadSubscriptionId: str(obj(object.metadata).voxlead_subscription_id) } });
        break;
      case 'customer.subscription.updated': {
        const ref = { providerSubscriptionId: str(object.id), voxleadSubscriptionId: str(obj(object.metadata).voxlead_subscription_id) };
        events.push({ type: object.pause_collection ? 'subscription.paused' : 'subscription.resumed', ref });
        break;
      }
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed': {
        const refundId = str(object.id);
        const paymentId = idOf(object.payment_intent) ?? idOf(object.charge);
        const status = str(object.status);
        if (refundId && paymentId) {
          events.push({
            type: 'refund.updated',
            providerPaymentId: paymentId,
            providerRefundId: refundId,
            amountMinor: num(object.amount) ?? 0,
            status: status === 'succeeded' ? 'processed' : status === 'failed' || status === 'canceled' ? 'failed' : 'pending',
          });
        }
        break;
      }
      default:
        break;
    }
    return { eventId, eventType, events };
  }
}
