import type { Queryable } from '@voxlead/database';
import type {
  BillingInterval,
  BillingMode,
  BillingProviderKey,
  InvoiceDTO,
  PaymentDTO,
  PlanDTO,
  PlanFeatureDTO,
  PlanPriceDTO,
  SubscriptionDTO,
  SubscriptionEventDTO,
  SubscriptionStatus,
} from '@voxlead/shared-types';

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());
const isoReq = (v: unknown): string => new Date(v as string).toISOString();

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------
interface PlanRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  status: 'active' | 'archived';
  is_public: boolean;
  is_custom: boolean;
  trial_days: number;
  sort_order: number;
}
interface PriceRow {
  id: string;
  plan_id: string;
  billing_interval: BillingInterval;
  currency: string;
  amount_minor: string | number;
  tax_rate_bps: number;
  status: 'active' | 'archived';
}

export function toPrice(r: PriceRow): PlanPriceDTO {
  return {
    id: r.id,
    interval: r.billing_interval,
    currency: r.currency,
    amountMinor: Number(r.amount_minor),
    taxRateBps: Number(r.tax_rate_bps),
    status: r.status,
  };
}

/**
 * Loads plans with prices and entitlements. Under user context RLS limits this
 * to active public plans (plus plans the caller's org subscribes to);
 * Superadmins and service context see everything.
 */
export async function fetchPlanCatalog(
  tx: Queryable,
  opts: { includeArchived?: boolean; planId?: string } = {},
): Promise<{ plans: PlanDTO[]; features: PlanFeatureDTO[] }> {
  // Sequential on purpose: these run on one transaction connection.
  const plans = await tx.query<PlanRow>(
      `select id, key, name, description, status, is_public, is_custom, trial_days, sort_order
         from public.plans
        where ($1 or (status = 'active' and is_public)) and ($2::uuid is null or id = $2::uuid)
        order by sort_order, name`,
      [opts.includeArchived ?? false, opts.planId ?? null],
    );
  const prices = await tx.query<PriceRow>(
      `select id, plan_id, billing_interval, currency, amount_minor, tax_rate_bps, status
         from public.plan_prices
        where ($1 or status = 'active')
        order by currency, billing_interval, created_at`,
      [opts.includeArchived ?? false],
    );
  const entitlements = await tx.query<{ plan_id: string; feature_key: string; enabled: boolean; limit_value: number | null; kind: string }>(
      `select e.plan_id, e.feature_key, e.enabled, e.limit_value, f.kind
         from public.plan_entitlements e join public.plan_features f on f.key = e.feature_key`,
    );
  const features = await tx.query<{ key: string; name: string; description: string | null; kind: 'boolean' | 'limit' }>(
      `select key, name, description, kind from public.plan_features order by sort_order, key`,
    );

  const result: PlanDTO[] = plans.rows.map((p) => {
    const ents = entitlements.rows.filter((e) => e.plan_id === p.id);
    const featureMap: Record<string, boolean> = {};
    const limitMap: Record<string, number | null> = {};
    for (const f of features.rows) {
      const e = ents.find((x) => x.feature_key === f.key);
      if (f.kind === 'boolean') featureMap[f.key] = !!e?.enabled;
      else limitMap[f.key] = !e || !e.enabled ? 0 : e.limit_value === null ? null : Number(e.limit_value);
    }
    return {
      id: p.id,
      key: p.key,
      name: p.name,
      description: p.description,
      status: p.status,
      isPublic: p.is_public,
      isCustom: p.is_custom,
      trialDays: Number(p.trial_days),
      sortOrder: Number(p.sort_order),
      prices: prices.rows.filter((r) => r.plan_id === p.id).map(toPrice),
      entitlements: { features: featureMap, limits: limitMap },
    };
  });
  return { plans: result, features: features.rows };
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------
export interface SubscriptionRow {
  id: string;
  organization_id: string;
  plan_id: string;
  plan_price_id: string | null;
  status: SubscriptionStatus;
  provider: BillingProviderKey | null;
  environment: BillingMode | null;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  provider_checkout_id: string | null;
  trial_ends_at: Date | null;
  current_period_start: Date | null;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
  canceled_at: Date | null;
  grace_ends_at: Date | null;
  paused_at: Date | null;
  pending_plan_price_id: string | null;
  created_by: string | null;
  created_at: Date;
}

export const SUBSCRIPTION_COLUMNS = `s.id, s.organization_id, s.plan_id, s.plan_price_id, s.status, s.provider,
  s.environment, s.provider_customer_id, s.provider_subscription_id, s.provider_checkout_id,
  s.trial_ends_at, s.current_period_start, s.current_period_end, s.cancel_at_period_end,
  s.canceled_at, s.grace_ends_at, s.paused_at, s.pending_plan_price_id, s.created_by, s.created_at`;

/** The subscription governing access (live first, else latest ended). Works under RLS. */
export async function fetchGoverningSubscription(tx: Queryable, orgId: string): Promise<SubscriptionDTO | null> {
  const { rows } = await tx.query<
    SubscriptionRow & {
      plan_key: string;
      plan_name: string;
      price: PriceRow | null;
      pending_price: PriceRow | null;
      pending_plan_key: string | null;
      pending_plan_name: string | null;
    }
  >(
    `select ${SUBSCRIPTION_COLUMNS}, p.key as plan_key, p.name as plan_name,
            to_jsonb(pp) as price, to_jsonb(np) as pending_price,
            npl.key as pending_plan_key, npl.name as pending_plan_name
       from public.subscriptions s
       join public.plans p on p.id = s.plan_id
       left join public.plan_prices pp on pp.id = s.plan_price_id
       left join public.plan_prices np on np.id = s.pending_plan_price_id
       left join public.plans npl on npl.id = np.plan_id
      where s.organization_id = $1 and s.status <> 'incomplete'
      order by (s.status in ('trialing', 'active', 'past_due', 'paused')) desc, s.created_at desc
      limit 1`,
    [orgId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    plan: { id: r.plan_id, key: r.plan_key, name: r.plan_name },
    price: r.price ? toPrice(r.price) : null,
    pendingChange:
      r.pending_price && r.pending_plan_key
        ? { plan: { key: r.pending_plan_key, name: r.pending_plan_name ?? r.pending_plan_key }, price: toPrice(r.pending_price) }
        : null,
    provider: r.provider,
    environment: r.environment,
    trialEndsAt: iso(r.trial_ends_at),
    currentPeriodStart: iso(r.current_period_start),
    currentPeriodEnd: iso(r.current_period_end),
    cancelAtPeriodEnd: r.cancel_at_period_end,
    canceledAt: iso(r.canceled_at),
    graceEndsAt: iso(r.grace_ends_at),
    pausedAt: iso(r.paused_at),
    createdAt: isoReq(r.created_at),
  };
}

export async function fetchSubscriptionEvents(tx: Queryable, orgId: string, limit = 20): Promise<SubscriptionEventDTO[]> {
  const { rows } = await tx.query<{
    id: string;
    event_type: string;
    from_status: string | null;
    to_status: string | null;
    source: SubscriptionEventDTO['source'];
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `select id, event_type, from_status, to_status, source, metadata, created_at
       from public.subscription_events where organization_id = $1
      order by created_at desc, id desc limit $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    source: r.source,
    metadata: r.metadata ?? {},
    createdAt: isoReq(r.created_at),
  }));
}

// ---------------------------------------------------------------------------
// Invoices + payments
// ---------------------------------------------------------------------------
interface InvoiceRow {
  id: string;
  number: string;
  status: InvoiceDTO['status'];
  currency: string;
  subtotal_minor: string | number;
  tax_minor: string | number;
  total_minor: string | number;
  amount_paid_minor: string | number;
  tax_rate_bps: number;
  description: string | null;
  line_items: InvoiceDTO['lineItems'];
  billing_snapshot: InvoiceDTO['billingSnapshot'];
  period_start: Date | null;
  period_end: Date | null;
  issued_at: Date;
  paid_at: Date | null;
  provider: BillingProviderKey | null;
  environment: BillingMode | null;
}

const INVOICE_COLUMNS = `id, number, status, currency, subtotal_minor, tax_minor, total_minor, amount_paid_minor,
  tax_rate_bps, description, line_items, billing_snapshot, period_start, period_end, issued_at, paid_at,
  provider, environment`;

function toInvoice(r: InvoiceRow): InvoiceDTO {
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    currency: r.currency,
    subtotalMinor: Number(r.subtotal_minor),
    taxMinor: Number(r.tax_minor),
    totalMinor: Number(r.total_minor),
    amountPaidMinor: Number(r.amount_paid_minor),
    taxRateBps: Number(r.tax_rate_bps),
    description: r.description,
    lineItems: (r.line_items ?? []).map((l) => ({ ...l, amountMinor: Number(l.amountMinor) })),
    billingSnapshot: r.billing_snapshot ?? {},
    periodStart: iso(r.period_start),
    periodEnd: iso(r.period_end),
    issuedAt: isoReq(r.issued_at),
    paidAt: iso(r.paid_at),
    provider: r.provider,
    environment: r.environment,
  };
}

export async function fetchInvoices(tx: Queryable, orgId: string, invoiceId?: string): Promise<InvoiceDTO[]> {
  const { rows } = await tx.query<InvoiceRow>(
    `select ${INVOICE_COLUMNS} from public.invoices
      where organization_id = $1 and ($2::uuid is null or id = $2::uuid)
      order by issued_at desc, number desc limit 200`,
    [orgId, invoiceId ?? null],
  );
  return rows.map(toInvoice);
}

export async function fetchPayments(tx: Queryable, orgId: string): Promise<PaymentDTO[]> {
  const { rows } = await tx.query<{
    id: string;
    invoice_id: string | null;
    provider: BillingProviderKey;
    environment: BillingMode;
    amount_minor: string | number;
    amount_refunded_minor: string | number;
    currency: string;
    status: PaymentDTO['status'];
    method: string | null;
    failure_message: string | null;
    paid_at: Date | null;
    created_at: Date;
  }>(
    `select id, invoice_id, provider, environment, amount_minor, amount_refunded_minor, currency, status,
            method, failure_message, paid_at, created_at
       from public.subscription_payments where organization_id = $1
      order by created_at desc limit 200`,
    [orgId],
  );
  return rows.map((r) => ({
    id: r.id,
    invoiceId: r.invoice_id,
    provider: r.provider,
    environment: r.environment,
    amountMinor: Number(r.amount_minor),
    amountRefundedMinor: Number(r.amount_refunded_minor),
    currency: r.currency,
    status: r.status,
    method: r.method,
    failureMessage: r.failure_message,
    paidAt: iso(r.paid_at),
    createdAt: isoReq(r.created_at),
  }));
}
