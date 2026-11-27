import type { BillingInterval } from '@voxlead/shared-types';

export type PaymentProviderKey = 'mock' | 'razorpay' | 'stripe';

export interface ProviderPrice {
  id: string;
  interval: BillingInterval;
  currency: string;
  amountMinor: number;
  planKey: string;
  planName: string;
}

export interface CheckoutRequest {
  voxleadSubscriptionId: string;
  organizationId: string;
  organizationName: string;
  customerEmail: string | null;
  price: ProviderPrice;
  /** Provider catalog id for the price (Razorpay plan / Stripe price), from ensurePriceRef. */
  priceRef: string | null;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutResult {
  providerSubscriptionId?: string;
  providerCheckoutId?: string;
  providerCustomerId?: string;
  /** Data the browser needs (never secrets). */
  client:
    | { kind: 'mock' }
    | { kind: 'razorpay'; keyId: string; subscriptionId: string }
    | { kind: 'stripe'; url: string };
}

export interface ProviderSubscriptionRef {
  providerSubscriptionId: string;
}

/** Provider-agnostic billing events produced from VERIFIED webhooks only. */
export interface SubscriptionRef {
  providerSubscriptionId?: string | null;
  /** Our subscription id, echoed back from provider notes/metadata (used only to link a new checkout). */
  voxleadSubscriptionId?: string | null;
  providerCheckoutId?: string | null;
  providerCustomerId?: string | null;
}

export interface PaymentInfo {
  providerPaymentId: string;
  amountMinor: number;
  currency: string;
  method?: string | null;
  paidAt?: Date | null;
  failureCode?: string | null;
  failureMessage?: string | null;
}

export type BillingEvent =
  | { type: 'subscription.linked'; ref: SubscriptionRef }
  | { type: 'subscription.activated'; ref: SubscriptionRef; periodStart?: Date | null; periodEnd?: Date | null }
  | {
      type: 'payment.succeeded';
      ref: SubscriptionRef;
      payment: PaymentInfo;
      periodStart?: Date | null;
      periodEnd?: Date | null;
      providerInvoiceId?: string | null;
      /** Plan-change proration charge rather than a renewal. */
      isProration?: boolean;
    }
  | { type: 'payment.failed'; ref: SubscriptionRef; payment?: PaymentInfo | null }
  | { type: 'subscription.canceled'; ref: SubscriptionRef }
  | { type: 'subscription.paused'; ref: SubscriptionRef }
  | { type: 'subscription.resumed'; ref: SubscriptionRef }
  | {
      type: 'refund.updated';
      providerPaymentId: string;
      providerRefundId: string;
      amountMinor: number;
      status: 'pending' | 'processed' | 'failed';
    };

export interface ParsedWebhook {
  eventId: string;
  eventType: string;
  events: BillingEvent[];
}

export interface BillingProvider {
  readonly key: PaymentProviderKey;
  /** Creates (or returns) the provider-side catalog object for a price. */
  ensurePriceRef(price: ProviderPrice): Promise<string | null>;
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>;
  /** 'now' = immediate prorated change; 'period_end' = new price from the next renewal. */
  changePrice(sub: ProviderSubscriptionRef, price: ProviderPrice, priceRef: string | null, when: 'now' | 'period_end'): Promise<void>;
  cancelAtPeriodEnd(sub: ProviderSubscriptionRef): Promise<void>;
  undoCancel(sub: ProviderSubscriptionRef): Promise<void>;
  pause(sub: ProviderSubscriptionRef): Promise<void>;
  resume(sub: ProviderSubscriptionRef): Promise<void>;
  refund(providerPaymentId: string, amountMinor: number, currency: string, reason: string): Promise<{ providerRefundId: string; status: 'pending' | 'processed' }>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): boolean;
  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ParsedWebhook;
}

/** A provider API failure. `message` is safe to log; it never contains credentials. */
export class ProviderError extends Error {
  constructor(
    public readonly provider: PaymentProviderKey,
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export class UnsupportedOperationError extends Error {
  constructor(public readonly provider: PaymentProviderKey, operation: string) {
    super(`${provider} does not support ${operation}.`);
    this.name = 'UnsupportedOperationError';
  }
}

export function fromUnixSeconds(value: unknown): Date | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? new Date(value * 1000) : null;
}
