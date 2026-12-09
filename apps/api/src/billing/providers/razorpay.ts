import { createHash } from 'node:crypto';
import { verifyRazorpayWebhook } from '../signatures.js';
import {
  fromUnixSeconds,
  ProviderError,
  UnsupportedOperationError,
  type BillingEvent,
  type BillingProvider,
  type CheckoutRequest,
  type CheckoutResult,
  type ParsedWebhook,
  type PaymentInfo,
  type ProviderPrice,
  type ProviderSubscriptionRef,
  type SubscriptionRef,
} from './types.js';

const API_BASE = 'https://api.razorpay.com/v1';

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Razorpay Subscriptions adapter (India, INR). Uses VoxLead's own Razorpay
 * merchant account; keys come from server-side environment variables only.
 * The browser receives just the public key id and the subscription id for
 * Razorpay Checkout. Payment state is taken only from signed webhooks.
 */
export class RazorpayBillingProvider implements BillingProvider {
  readonly key = 'razorpay' as const;

  constructor(
    private readonly creds: RazorpayCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request<T = Json>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: Json): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${API_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.creds.keyId}:${this.creds.keySecret}`).toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ProviderError('razorpay', 0, 'Razorpay could not be reached.');
    }
    const payload = obj(await res.json().catch(() => ({})));
    if (!res.ok) {
      const error = obj(payload.error);
      throw new ProviderError('razorpay', res.status, str(error.description) ?? `Razorpay request failed (${res.status}).`, str(error.code) ?? undefined);
    }
    return payload as T;
  }

  async ensurePriceRef(price: ProviderPrice): Promise<string> {
    const plan = await this.request<{ id: string }>('POST', '/plans', {
      period: price.interval === 'year' ? 'yearly' : 'monthly',
      interval: 1,
      item: {
        name: `AI Call Sathi ${price.planName} (${price.interval === 'year' ? 'annual' : 'monthly'})`,
        amount: price.amountMinor,
        currency: price.currency,
        description: `AI Call Sathi ${price.planName} subscription`,
      },
      notes: { voxlead_plan_price_id: price.id, voxlead_plan: price.planKey },
    });
    return plan.id;
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    if (!req.priceRef) throw new ProviderError('razorpay', 0, 'Missing Razorpay plan id.');
    const sub = await this.request<{ id: string; customer_id?: string }>('POST', '/subscriptions', {
      plan_id: req.priceRef,
      // Number of billing cycles before Razorpay ends the subscription (10 years).
      total_count: req.price.interval === 'year' ? 10 : 120,
      quantity: 1,
      customer_notify: 1,
      notes: { voxlead_subscription_id: req.voxleadSubscriptionId, organization_id: req.organizationId },
    });
    return {
      providerSubscriptionId: sub.id,
      providerCustomerId: sub.customer_id ?? undefined,
      client: { kind: 'razorpay', keyId: this.creds.keyId, subscriptionId: sub.id },
    };
  }

  async changePrice(sub: ProviderSubscriptionRef, _price: ProviderPrice, priceRef: string | null, when: 'now' | 'period_end') {
    if (!priceRef) throw new ProviderError('razorpay', 0, 'Missing Razorpay plan id.');
    await this.request('PATCH', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, {
      plan_id: priceRef,
      quantity: 1,
      schedule_change_at: when === 'now' ? 'now' : 'cycle_end',
      customer_notify: 1,
    });
  }

  async cancelAtPeriodEnd(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}/cancel`, {
      cancel_at_cycle_end: 1,
    });
  }

  async undoCancel(): Promise<void> {
    // Razorpay has no API to withdraw a cancel-at-cycle-end request.
    throw new UnsupportedOperationError('razorpay', 'undoing a scheduled cancellation');
  }

  async pause(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}/pause`, { pause_at: 'now' });
  }

  async resume(sub: ProviderSubscriptionRef) {
    await this.request('POST', `/subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}/resume`, { resume_at: 'now' });
  }

  async refund(providerPaymentId: string, amountMinor: number, _currency: string, reason: string) {
    const refund = await this.request<{ id: string; status?: string }>(
      'POST',
      `/payments/${encodeURIComponent(providerPaymentId)}/refund`,
      { amount: amountMinor, speed: 'normal', notes: { reason: reason.slice(0, 250) } },
    );
    return { providerRefundId: refund.id, status: refund.status === 'processed' ? ('processed' as const) : ('pending' as const) };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): boolean {
    return verifyRazorpayWebhook(rawBody, headers['x-razorpay-signature'], this.creds.webhookSecret);
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ParsedWebhook {
    const body = obj(JSON.parse(rawBody.toString('utf8')));
    const eventType = str(body.event) ?? 'unknown';
    const eventId = headers['x-razorpay-event-id'] || `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
    const payload = obj(body.payload);
    const subscription = obj(obj(payload.subscription).entity);
    const payment = obj(obj(payload.payment).entity);
    const refund = obj(obj(payload.refund).entity);
    const notes = obj(subscription.notes);

    const ref: SubscriptionRef = {
      providerSubscriptionId: str(subscription.id),
      voxleadSubscriptionId: str(notes.voxlead_subscription_id),
      providerCustomerId: str(subscription.customer_id),
    };
    const periodStart = fromUnixSeconds(subscription.current_start);
    const periodEnd = fromUnixSeconds(subscription.current_end);
    const paymentInfo = (): PaymentInfo | null => {
      const id = str(payment.id);
      if (!id) return null;
      return {
        providerPaymentId: id,
        amountMinor: num(payment.amount) ?? 0,
        currency: str(payment.currency) ?? 'INR',
        method: str(payment.method),
        paidAt: fromUnixSeconds(payment.created_at),
        failureCode: str(payment.error_code),
        failureMessage: str(payment.error_description),
      };
    };

    const events: BillingEvent[] = [];
    switch (eventType) {
      case 'subscription.authenticated':
        events.push({ type: 'subscription.linked', ref });
        break;
      case 'subscription.activated':
        events.push({ type: 'subscription.activated', ref, periodStart, periodEnd });
        break;
      case 'subscription.charged': {
        const info = paymentInfo();
        if (info) {
          events.push({
            type: 'payment.succeeded',
            ref,
            payment: info,
            periodStart,
            periodEnd,
            providerInvoiceId: str(payment.invoice_id),
          });
        }
        break;
      }
      case 'subscription.pending':
      case 'subscription.halted':
        events.push({ type: 'payment.failed', ref, payment: paymentInfo() });
        break;
      case 'subscription.cancelled':
      case 'subscription.completed':
        events.push({ type: 'subscription.canceled', ref });
        break;
      case 'subscription.paused':
        events.push({ type: 'subscription.paused', ref });
        break;
      case 'subscription.resumed':
        events.push({ type: 'subscription.resumed', ref });
        break;
      case 'refund.processed':
      case 'refund.failed':
      case 'refund.created': {
        const refundId = str(refund.id);
        const paymentId = str(refund.payment_id) ?? str(payment.id);
        if (refundId && paymentId) {
          events.push({
            type: 'refund.updated',
            providerPaymentId: paymentId,
            providerRefundId: refundId,
            amountMinor: num(refund.amount) ?? 0,
            status: eventType === 'refund.processed' ? 'processed' : eventType === 'refund.failed' ? 'failed' : 'pending',
          });
        }
        break;
      }
      default:
        break; // Recorded and ignored.
    }
    return { eventId, eventType, events };
  }
}
