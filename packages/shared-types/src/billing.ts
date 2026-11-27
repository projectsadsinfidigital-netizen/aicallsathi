/**
 * VoxLead subscription billing vocabulary. Billing covers only VoxLead's own
 * software subscription — never customers' third-party provider usage.
 * Values must match supabase/migrations/20261127000400_billing.sql.
 */

/** Billing environment. Separate from integration mode; never switched automatically. */
export const BILLING_MODES = ['mock', 'sandbox', 'live'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

export const BILLING_PROVIDERS = ['mock', 'razorpay', 'stripe', 'manual'] as const;
export type BillingProviderKey = (typeof BILLING_PROVIDERS)[number];

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const SUBSCRIPTION_STATUSES = [
  'incomplete',
  'trialing',
  'active',
  'past_due',
  'paused',
  'canceled',
  'expired',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * Access state computed by the database (app.subscription_access_state).
 * Only trialing / active / renewal_pending / grace grant features.
 */
export const ACCESS_STATES = ['none', 'trialing', 'active', 'renewal_pending', 'grace', 'paused', 'expired'] as const;
export type AccessState = (typeof ACCESS_STATES)[number];

export const FEATURE_KEYS = [
  'crm_basic',
  'crm_advanced',
  'ai_agent_basic',
  'ai_agent_multiple',
  'campaign_management',
  'workflow_basic',
  'workflow_advanced',
  'whatsapp_integration',
  'meta_integration',
  'google_integration',
  'website_integration',
  'website_chatbot',
  'website_form_builder',
  'website_analytics',
  'custom_fields',
  'custom_pipelines',
  'advanced_analytics',
  'custom_dashboards',
  'api_access',
  'white_label',
  'priority_support',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const LIMIT_KEYS = ['websites', 'team_members', 'ai_agents'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** Currency and payment provider are chosen from the organization's country. */
export function billingRegionFor(countryCode: string | null | undefined):
  | { currency: 'INR'; provider: 'razorpay' }
  | { currency: 'USD'; provider: 'stripe' }
  | null {
  if (!countryCode) return null;
  return countryCode.toUpperCase() === 'IN' ? { currency: 'INR', provider: 'razorpay' } : { currency: 'USD', provider: 'stripe' };
}

/** Formats an amount in minor units (paise / cents). */
export function formatMoney(amountMinor: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale ?? (currency === 'INR' ? 'en-IN' : 'en-US'), {
    style: 'currency',
    currency,
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

export interface PlanPriceDTO {
  id: string;
  interval: BillingInterval;
  currency: string;
  amountMinor: number;
  /** Tax included in amountMinor, in basis points (1800 = 18% GST). */
  taxRateBps: number;
  status: 'active' | 'archived';
}

export interface PlanEntitlementsDTO {
  features: Record<string, boolean>;
  /** null = unlimited */
  limits: Record<string, number | null>;
}

export interface PlanDTO {
  id: string;
  key: string;
  name: string;
  description: string | null;
  status: 'active' | 'archived';
  isPublic: boolean;
  /** Custom plans are sold by the sales team (no self-serve checkout). */
  isCustom: boolean;
  trialDays: number;
  sortOrder: number;
  prices: PlanPriceDTO[];
  entitlements: PlanEntitlementsDTO;
}

export interface PlanFeatureDTO {
  key: string;
  name: string;
  description: string | null;
  kind: 'boolean' | 'limit';
}

export interface PlanCatalogDTO {
  plans: PlanDTO[];
  features: PlanFeatureDTO[];
  billingMode: BillingMode;
  /** Region resolved from the organization's country (null until a country is set). */
  region: { currency: string; provider: BillingProviderKey } | null;
}

/** Access + entitlements, readable by every member (drives UI gating). */
export interface BillingStateDTO {
  state: AccessState;
  hasAccess: boolean;
  subscriptionId: string | null;
  plan: { key: string; name: string } | null;
  subscription: {
    status: SubscriptionStatus;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    graceEndsAt: string | null;
  } | null;
  features: Record<string, boolean>;
  limits: Record<string, number | null>;
  usage: { team_members: number };
  trialEligible: boolean;
  billingMode: BillingMode;
  /** Whether customers may pause (BILLING_ALLOW_PAUSE). */
  pauseEnabled: boolean;
}

export interface SubscriptionDTO {
  id: string;
  status: SubscriptionStatus;
  plan: { id: string; key: string; name: string };
  price: PlanPriceDTO | null;
  pendingChange: { plan: { key: string; name: string }; price: PlanPriceDTO } | null;
  provider: BillingProviderKey | null;
  environment: BillingMode | null;
  trialEndsAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  graceEndsAt: string | null;
  pausedAt: string | null;
  createdAt: string;
}

export interface InvoiceLineItemDTO {
  description: string;
  quantity: number;
  amountMinor: number;
}

export interface InvoiceDTO {
  id: string;
  number: string;
  status: 'open' | 'paid' | 'void' | 'uncollectible';
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  taxRateBps: number;
  description: string | null;
  lineItems: InvoiceLineItemDTO[];
  billingSnapshot: { organizationName?: string; countryCode?: string | null; [key: string]: unknown };
  periodStart: string | null;
  periodEnd: string | null;
  issuedAt: string;
  paidAt: string | null;
  provider: BillingProviderKey | null;
  environment: BillingMode | null;
}

export interface PaymentDTO {
  id: string;
  invoiceId: string | null;
  provider: BillingProviderKey;
  environment: BillingMode;
  amountMinor: number;
  amountRefundedMinor: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed' | 'refunded' | 'partially_refunded';
  method: string | null;
  failureMessage: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface SubscriptionEventDTO {
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  source: 'user' | 'provider' | 'system' | 'superadmin';
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** What the browser needs to complete payment. Payment is confirmed only by verified webhooks. */
export type CheckoutDTO =
  | { kind: 'mock'; subscriptionId: string; checkoutId: string }
  | {
      kind: 'razorpay';
      subscriptionId: string;
      razorpay: { keyId: string; subscriptionId: string; name: string; description: string; prefillEmail: string | null };
    }
  | { kind: 'stripe'; subscriptionId: string; url: string };

export interface PlanChangeResultDTO {
  /** 'immediate' upgrades now (prorated); 'scheduled' applies at the next renewal. */
  effective: 'immediate' | 'scheduled';
  subscription: SubscriptionDTO;
}
