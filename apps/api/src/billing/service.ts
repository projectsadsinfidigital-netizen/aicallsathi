import { withServiceContext, type Database, type Queryable, type RequestMeta } from '@voxlead/database';
import {
  billingRegionFor,
  type BillingInterval,
  type BillingMode,
  type CheckoutDTO,
  type PlanChangeResultDTO,
} from '@voxlead/shared-types';
import type { Logger } from 'pino';
import type { ApiConfig } from '../config.js';
import { HttpError, messageFor } from '../http/errors.js';
import { addInterval, isImmediateChange, laterOf, prorationFor, taxBreakdown } from './lifecycle.js';
import { newMockEventId, newMockPaymentId } from './providers/mock.js';
import {
  ProviderError,
  UnsupportedOperationError,
  type BillingEvent,
  type BillingProvider,
  type ParsedWebhook,
  type PaymentInfo,
  type PaymentProviderKey,
  type ProviderPrice,
  type ProviderRegistry,
  type SubscriptionRef,
} from './providers/index.js';
import { fetchGoverningSubscription, SUBSCRIPTION_COLUMNS, type SubscriptionRow } from './queries.js';

export interface BillingServiceDeps {
  db: Database;
  config: ApiConfig;
  logger: Logger;
  providers: ProviderRegistry;
}

/** An authorized customer acting on their organization (permission already checked). */
export interface BillingActor {
  orgId: string;
  userId: string;
  email: string | null;
  meta: RequestMeta;
}

interface PriceInfo extends ProviderPrice {
  planId: string;
  taxRateBps: number;
}

type ApplyOutcome = { orgId: string | null; outcome: 'applied' | 'ignored' | 'failed'; note?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE_STATUSES = `('trialing', 'active', 'past_due', 'paused')`;

const fail = (status: number, code: string) => new HttpError(status, code, messageFor(code));
const toDate = (v: unknown): Date | null => (v == null ? null : new Date(v as string));
const day = (d: Date) => d.toISOString().slice(0, 10);

const PRICE_SELECT = `select pp.id, pp.plan_id, p.key as plan_key, p.name as plan_name, pp.billing_interval,
                             pp.currency, pp.amount_minor, pp.tax_rate_bps
                        from public.plan_prices pp join public.plans p on p.id = pp.plan_id`;

interface PriceSqlRow {
  id: string;
  plan_id: string;
  plan_key: string;
  plan_name: string;
  billing_interval: BillingInterval;
  currency: string;
  amount_minor: string | number;
  tax_rate_bps: number;
}

function toPriceInfo(r: PriceSqlRow): PriceInfo {
  return {
    id: r.id,
    planId: r.plan_id,
    planKey: r.plan_key,
    planName: r.plan_name,
    interval: r.billing_interval,
    currency: r.currency,
    amountMinor: Number(r.amount_minor),
    taxRateBps: Number(r.tax_rate_bps),
  };
}

async function loadPrice(tx: Queryable, priceId: string): Promise<PriceInfo> {
  const { rows } = await tx.query<PriceSqlRow>(`${PRICE_SELECT} where pp.id = $1`, [priceId]);
  if (!rows[0]) throw new Error(`Price ${priceId} not found`);
  return toPriceInfo(rows[0]);
}

/** A price customers can buy: active public self-serve plan + active price. */
async function findPurchasablePrice(tx: Queryable, planKey: string, interval: BillingInterval, currency: string) {
  const { rows } = await tx.query<PriceSqlRow>(
    `${PRICE_SELECT}
      where p.key = $1 and p.status = 'active' and p.is_public and not p.is_custom
        and pp.status = 'active' and pp.billing_interval = $2 and pp.currency = $3`,
    [planKey, interval, currency],
  );
  return rows[0] ? toPriceInfo(rows[0]) : null;
}

async function addEvent(
  tx: Queryable,
  sub: { id: string; organization_id: string },
  eventType: string,
  from: string | null,
  to: string | null,
  source: 'user' | 'provider' | 'system' | 'superadmin',
  metadata: Record<string, unknown> = {},
) {
  await tx.query(
    `insert into public.subscription_events
       (organization_id, subscription_id, event_type, from_status, to_status, source, actor_user_id, metadata)
     values ($1, $2, $3, $4, $5, $6, auth.uid(), $7::jsonb)`,
    [sub.organization_id, sub.id, eventType, from, to, source, JSON.stringify(metadata)],
  );
}

async function lockLiveSubscription(tx: Queryable, orgId: string): Promise<SubscriptionRow | null> {
  const { rows } = await tx.query<SubscriptionRow>(
    `select ${SUBSCRIPTION_COLUMNS} from public.subscriptions s
      where s.organization_id = $1 and s.status in ${LIVE_STATUSES} for update`,
    [orgId],
  );
  return rows[0] ?? null;
}

/**
 * VoxLead subscription lifecycle. All writes run as service_role inside a single
 * transaction per operation, with the subscription row locked. Customer actions
 * are authorized by the route (billing.manage) before reaching this service.
 * Payment state changes come ONLY from verified provider events.
 */
export class BillingService {
  constructor(private readonly d: BillingServiceDeps) {}

  get mode(): BillingMode {
    return this.d.config.billing.mode;
  }

  private tx<T>(meta: RequestMeta, actorUserId: string | undefined, fn: (tx: Queryable) => Promise<T>) {
    return withServiceContext(this.d.db, meta, fn, { actorUserId });
  }

  private provider(key: string | null): BillingProvider {
    const provider = key ? this.d.providers[key as PaymentProviderKey] : undefined;
    if (!provider) {
      if (key === 'manual') throw fail(409, 'NOT_SUPPORTED_BY_PROVIDER');
      throw fail(503, 'PAYMENT_PROVIDER_NOT_CONFIGURED');
    }
    return provider;
  }

  /** Converts provider failures into safe API errors (details go to the log only). */
  private async callProvider<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof UnsupportedOperationError) throw fail(409, 'NOT_SUPPORTED_BY_PROVIDER');
      if (error instanceof ProviderError) {
        this.d.logger.warn({ provider: error.provider, status: error.status, code: error.code, msg: error.message }, 'Payment provider error');
        throw fail(502, 'PAYMENT_PROVIDER_ERROR');
      }
      throw error;
    }
  }

  private requireMockMode() {
    if (this.mode !== 'mock') throw fail(404, 'MOCK_MODE_ONLY');
  }

  /** Provider catalog id for a price in the current environment, created once on demand. */
  private async ensurePriceRef(tx: Queryable, provider: BillingProvider, price: PriceInfo): Promise<string | null> {
    if (provider.key === 'mock') return null;
    const env = this.mode;
    const existing = await tx.query<{ provider_ref: string }>(
      `select provider_ref from public.plan_price_provider_refs where plan_price_id = $1 and provider = $2 and environment = $3`,
      [price.id, provider.key, env],
    );
    if (existing.rows[0]) return existing.rows[0].provider_ref;
    const ref = await this.callProvider(() => provider.ensurePriceRef(price));
    if (!ref) return null;
    await tx.query(
      `insert into public.plan_price_provider_refs (plan_price_id, provider, environment, provider_ref)
       values ($1, $2, $3, $4) on conflict do nothing`,
      [price.id, provider.key, env, ref],
    );
    return ref;
  }

  // -------------------------------------------------------------------------
  // Customer actions
  // -------------------------------------------------------------------------

  async checkout(actor: BillingActor, input: { planKey: string; interval: BillingInterval }): Promise<CheckoutDTO> {
    const prep = await this.tx(actor.meta, actor.userId, async (tx) => {
      const { rows: orgs } = await tx.query<{ name: string; country_code: string | null; status: string }>(
        `select name, country_code, status from public.organizations where id = $1 for update`,
        [actor.orgId],
      );
      const org = orgs[0];
      if (!org || org.status !== 'active') throw fail(403, 'ORGANIZATION_SUSPENDED');
      const region = billingRegionFor(org.country_code);
      if (!region) throw fail(422, 'COUNTRY_REQUIRED');
      const providerKey: PaymentProviderKey = this.mode === 'mock' ? 'mock' : region.provider;
      this.provider(providerKey);

      const { rows: paid } = await tx.query(
        `select 1 from public.subscriptions where organization_id = $1 and status in ('active', 'past_due', 'paused')`,
        [actor.orgId],
      );
      if (paid.length) throw fail(409, 'SUBSCRIPTION_EXISTS');

      const price = await findPurchasablePrice(tx, input.planKey, input.interval, region.currency);
      if (!price) throw fail(404, 'PRICE_NOT_AVAILABLE');

      // Only one open checkout at a time.
      await tx.query(
        `update public.subscriptions set status = 'expired', ended_at = now()
          where organization_id = $1 and status = 'incomplete'`,
        [actor.orgId],
      );
      const { rows } = await tx.query<{ id: string }>(
        `insert into public.subscriptions (organization_id, plan_id, plan_price_id, status, provider, environment, created_by)
         values ($1, $2, $3, 'incomplete', $4, $5, $6) returning id`,
        [actor.orgId, price.planId, price.id, providerKey, this.mode, actor.userId],
      );
      const subId = rows[0]!.id;
      await tx.query(
        `insert into public.subscription_items (subscription_id, organization_id, plan_price_id, unit_amount_minor, currency)
         values ($1, $2, $3, $4, $5)`,
        [subId, actor.orgId, price.id, price.amountMinor, price.currency],
      );
      await addEvent(tx, { id: subId, organization_id: actor.orgId }, 'checkout_started', null, 'incomplete', 'user', {
        plan: price.planKey,
        interval: price.interval,
        currency: price.currency,
        amount_minor: price.amountMinor,
        provider: providerKey,
      });
      return { subId, orgName: org.name, price, providerKey };
    });

    const provider = this.provider(prep.providerKey);
    const base = `${this.d.config.publicAppUrl}/o/${actor.orgId}/subscription`;
    try {
      const result = await this.tx(actor.meta, actor.userId, async (tx) => {
        const priceRef = await this.ensurePriceRef(tx, provider, prep.price);
        const created = await this.callProvider(() =>
          provider.createCheckout({
            voxleadSubscriptionId: prep.subId,
            organizationId: actor.orgId,
            organizationName: prep.orgName,
            customerEmail: actor.email,
            price: prep.price,
            priceRef,
            successUrl: `${base}?checkout=success`,
            cancelUrl: `${base}?checkout=canceled`,
          }),
        );
        await tx.query(
          `update public.subscriptions
              set provider_subscription_id = $2, provider_checkout_id = $3, provider_customer_id = $4
            where id = $1`,
          [prep.subId, created.providerSubscriptionId ?? null, created.providerCheckoutId ?? null, created.providerCustomerId ?? null],
        );
        return created;
      });
      const client = result.client;
      if (client.kind === 'mock') return { kind: 'mock', subscriptionId: prep.subId, checkoutId: result.providerCheckoutId ?? prep.subId };
      if (client.kind === 'stripe') return { kind: 'stripe', subscriptionId: prep.subId, url: client.url };
      return {
        kind: 'razorpay',
        subscriptionId: prep.subId,
        razorpay: {
          keyId: client.keyId,
          subscriptionId: client.subscriptionId,
          name: 'AI Call Sathi',
          description: `${prep.price.planName} plan (${prep.price.interval === 'year' ? 'annual' : 'monthly'})`,
          prefillEmail: actor.email,
        },
      };
    } catch (error) {
      await this.tx(actor.meta, actor.userId, (tx) =>
        tx.query(`update public.subscriptions set status = 'expired', ended_at = now() where id = $1 and status = 'incomplete'`, [prep.subId]),
      );
      throw error;
    }
  }

  async changePlan(actor: BillingActor, input: { planKey: string; interval: BillingInterval }): Promise<PlanChangeResultDTO> {
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const sub = await lockLiveSubscription(tx, actor.orgId);
      if (!sub || sub.status === 'trialing' || !sub.plan_price_id) throw fail(409, 'NO_ACTIVE_SUBSCRIPTION');
      if (sub.status !== 'active') throw fail(409, 'INVALID_SUBSCRIPTION_STATE');
      if (sub.cancel_at_period_end) throw fail(409, 'CANCELLATION_SCHEDULED');

      const current = await loadPrice(tx, sub.plan_price_id);
      const next = await findPurchasablePrice(tx, input.planKey, input.interval, current.currency);
      if (!next) throw fail(404, 'PRICE_NOT_AVAILABLE');
      if (next.id === current.id) throw fail(409, 'ALREADY_ON_PLAN');

      const provider = this.provider(sub.provider);
      const immediate = isImmediateChange(current, next);
      const priceRef = await this.ensurePriceRef(tx, provider, next);
      await this.callProvider(() =>
        provider.changePrice({ providerSubscriptionId: sub.provider_subscription_id ?? '' }, next, priceRef, immediate ? 'now' : 'period_end'),
      );

      const change = { from_plan: current.planKey, to_plan: next.planKey, from_interval: current.interval, to_interval: next.interval };
      if (immediate) {
        const now = new Date();
        const periodStart = toDate(sub.current_period_start) ?? now;
        const periodEnd = toDate(sub.current_period_end) ?? addInterval(now, current.interval);
        const proration = prorationFor(current, next, periodStart, periodEnd, now);
        await tx.query(
          `update public.subscriptions set plan_id = $2, plan_price_id = $3, pending_plan_price_id = null where id = $1`,
          [sub.id, next.planId, next.id],
        );
        await this.replaceItem(tx, sub, next);
        if (proration.restartsPeriod) {
          // Interval change starts a new billing period now (the provider confirms via webhook).
          await tx.query(`update public.subscriptions set current_period_start = $2, current_period_end = $3 where id = $1`, [
            sub.id,
            now,
            addInterval(now, next.interval),
          ]);
        }
        await addEvent(tx, sub, 'plan_changed', sub.status, sub.status, 'user', { ...change, effective: 'immediate', direction: 'upgrade' });
        if (provider.key === 'mock' && proration.amountDueMinor > 0) {
          // SIMULATED proration charge (mock mode only; real providers report charges via webhooks).
          const restarted = proration.restartsPeriod;
          await this.recordPaidInvoice(tx, { ...sub, plan_price_id: next.id }, next, 'mock', {
            payment: { providerPaymentId: newMockPaymentId(), amountMinor: proration.amountDueMinor, currency: next.currency, method: 'simulated', paidAt: now },
            isProration: !restarted,
            periodStart: restarted ? now : null,
            periodEnd: restarted ? addInterval(now, next.interval) : null,
          });
        }
      } else {
        await tx.query(`update public.subscriptions set pending_plan_price_id = $2 where id = $1`, [sub.id, next.id]);
        await addEvent(tx, sub, 'change_scheduled', sub.status, sub.status, 'user', {
          ...change,
          effective: 'period_end',
          effective_at: sub.current_period_end,
        });
      }
      const subscription = (await fetchGoverningSubscription(tx, actor.orgId))!;
      return { effective: immediate ? 'immediate' : 'scheduled', subscription };
    });
  }

  async cancelScheduledChange(actor: BillingActor) {
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const sub = await lockLiveSubscription(tx, actor.orgId);
      if (!sub || !sub.pending_plan_price_id || !sub.plan_price_id) throw fail(409, 'NO_SCHEDULED_CHANGE');
      const current = await loadPrice(tx, sub.plan_price_id);
      const provider = this.provider(sub.provider);
      const priceRef = await this.ensurePriceRef(tx, provider, current);
      await this.callProvider(() =>
        provider.changePrice({ providerSubscriptionId: sub.provider_subscription_id ?? '' }, current, priceRef, 'period_end'),
      );
      await tx.query(`update public.subscriptions set pending_plan_price_id = null where id = $1`, [sub.id]);
      await addEvent(tx, sub, 'scheduled_change_canceled', sub.status, sub.status, 'user');
      return fetchGoverningSubscription(tx, actor.orgId);
    });
  }

  async cancel(actor: BillingActor) {
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const sub = await lockLiveSubscription(tx, actor.orgId);
      if (!sub) throw fail(409, 'NO_ACTIVE_SUBSCRIPTION');
      if (sub.status === 'trialing') {
        await tx.query(`update public.subscriptions set status = 'canceled', canceled_at = now(), ended_at = now() where id = $1`, [sub.id]);
        await addEvent(tx, sub, 'trial_canceled', 'trialing', 'canceled', 'user');
      } else if (!sub.cancel_at_period_end) {
        const provider = this.provider(sub.provider);
        await this.callProvider(() => provider.cancelAtPeriodEnd({ providerSubscriptionId: sub.provider_subscription_id ?? '' }));
        await tx.query(
          `update public.subscriptions set cancel_at_period_end = true, canceled_at = now(), pending_plan_price_id = null where id = $1`,
          [sub.id],
        );
        await addEvent(tx, sub, 'cancel_scheduled', sub.status, sub.status, 'user', { effective_at: sub.current_period_end });
      }
      return fetchGoverningSubscription(tx, actor.orgId);
    });
  }

  async resume(actor: BillingActor) {
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const sub = await lockLiveSubscription(tx, actor.orgId);
      if (!sub || !sub.cancel_at_period_end) throw fail(409, 'NOT_CANCELLING');
      if (!sub.current_period_end || toDate(sub.current_period_end)!.getTime() <= Date.now()) throw fail(409, 'INVALID_SUBSCRIPTION_STATE');
      const provider = this.provider(sub.provider);
      await this.callProvider(() => provider.undoCancel({ providerSubscriptionId: sub.provider_subscription_id ?? '' }));
      await tx.query(`update public.subscriptions set cancel_at_period_end = false, canceled_at = null where id = $1`, [sub.id]);
      await addEvent(tx, sub, 'cancel_withdrawn', sub.status, sub.status, 'user');
      return fetchGoverningSubscription(tx, actor.orgId);
    });
  }

  async pause(actor: BillingActor) {
    if (!this.d.config.billing.allowPause) throw fail(403, 'PAUSE_NOT_ENABLED');
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const sub = await lockLiveSubscription(tx, actor.orgId);
      if (!sub || sub.status !== 'active' || sub.cancel_at_period_end) throw fail(409, 'INVALID_SUBSCRIPTION_STATE');
      const provider = this.provider(sub.provider);
      await this.callProvider(() => provider.pause({ providerSubscriptionId: sub.provider_subscription_id ?? '' }));
      await tx.query(`update public.subscriptions set status = 'paused', paused_at = now() where id = $1`, [sub.id]);
      await addEvent(tx, sub, 'paused', 'active', 'paused', 'user');
      return fetchGoverningSubscription(tx, actor.orgId);
    });
  }

  async unpause(actor: BillingActor) {
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const sub = await lockLiveSubscription(tx, actor.orgId);
      if (!sub || sub.status !== 'paused') throw fail(409, 'INVALID_SUBSCRIPTION_STATE');
      const provider = this.provider(sub.provider);
      await this.callProvider(() => provider.resume({ providerSubscriptionId: sub.provider_subscription_id ?? '' }));
      await tx.query(`update public.subscriptions set status = 'active', paused_at = null where id = $1`, [sub.id]);
      await addEvent(tx, sub, 'resumed', 'paused', 'active', 'user');
      return fetchGoverningSubscription(tx, actor.orgId);
    });
  }

  // -------------------------------------------------------------------------
  // Mock mode: simulated provider outcomes (never available in sandbox/live)
  // -------------------------------------------------------------------------

  async mockCompleteCheckout(actor: BillingActor, subscriptionId: string, outcome: 'success' | 'failure') {
    this.requireMockMode();
    const { sub, price } = await this.tx(actor.meta, actor.userId, async (tx) => {
      const { rows } = await tx.query<SubscriptionRow>(
        `select ${SUBSCRIPTION_COLUMNS} from public.subscriptions s
          where s.id = $1 and s.organization_id = $2 and s.provider = 'mock' and s.status = 'incomplete'`,
        [subscriptionId, actor.orgId],
      );
      const found = rows[0];
      if (!found?.plan_price_id || !found.provider_subscription_id) throw fail(404, 'CHECKOUT_NOT_FOUND');
      return { sub: found, price: await loadPrice(tx, found.plan_price_id) };
    });
    const now = new Date();
    const ref = { providerSubscriptionId: sub.provider_subscription_id };
    const payment: PaymentInfo = { providerPaymentId: newMockPaymentId(), amountMinor: price.amountMinor, currency: price.currency, method: 'simulated', paidAt: now };
    const events: BillingEvent[] =
      outcome === 'success'
        ? [{ type: 'payment.succeeded', ref, payment, periodStart: now, periodEnd: addInterval(now, price.interval) }]
        : [{ type: 'payment.failed', ref, payment: { ...payment, paidAt: null, failureCode: 'SIMULATED_DECLINE', failureMessage: 'Simulated payment failure (mock mode).' } }];
    await this.processEvents(
      'mock',
      { eventId: newMockEventId(), eventType: `mock.checkout.${outcome}`, events },
      { simulated: true, kind: 'checkout', outcome, subscription_id: sub.id },
      true,
      { actorUserId: actor.userId, meta: actor.meta },
    );
  }

  async mockRenewal(actor: BillingActor, outcome: 'success' | 'failure') {
    this.requireMockMode();
    const { sub, price } = await this.tx(actor.meta, actor.userId, async (tx) => {
      const { rows } = await tx.query<SubscriptionRow>(
        `select ${SUBSCRIPTION_COLUMNS} from public.subscriptions s
          where s.organization_id = $1 and s.provider = 'mock' and s.status in ('active', 'past_due')`,
        [actor.orgId],
      );
      const found = rows[0];
      if (!found?.plan_price_id) throw fail(409, 'NO_ACTIVE_SUBSCRIPTION');
      return { sub: found, price: await loadPrice(tx, found.pending_plan_price_id ?? found.plan_price_id) };
    });
    const start = toDate(sub.current_period_end) ?? new Date();
    const ref = { providerSubscriptionId: sub.provider_subscription_id };
    const payment: PaymentInfo = { providerPaymentId: newMockPaymentId(), amountMinor: price.amountMinor, currency: price.currency, method: 'simulated', paidAt: new Date() };
    const events: BillingEvent[] =
      outcome === 'success'
        ? [{ type: 'payment.succeeded', ref, payment, periodStart: start, periodEnd: addInterval(start, price.interval) }]
        : [{ type: 'payment.failed', ref, payment: { ...payment, paidAt: null, failureCode: 'SIMULATED_DECLINE', failureMessage: 'Simulated renewal failure (mock mode).' } }];
    await this.processEvents(
      'mock',
      { eventId: newMockEventId(), eventType: `mock.renewal.${outcome}`, events },
      { simulated: true, kind: 'renewal', outcome, subscription_id: sub.id },
      true,
      { actorUserId: actor.userId, meta: actor.meta },
    );
  }

  // -------------------------------------------------------------------------
  // Webhooks
  // -------------------------------------------------------------------------

  /** Verifies and processes a provider webhook. Returns false for a bad signature. */
  async handleWebhook(providerKey: 'razorpay' | 'stripe', rawBody: Buffer, headers: Record<string, string | undefined>, meta: RequestMeta) {
    const provider = this.d.providers[providerKey];
    if (!provider) throw fail(404, 'ROUTE_NOT_FOUND');
    if (!provider.verifyWebhook(rawBody, headers)) {
      this.d.logger.warn({ provider: providerKey, requestId: meta.requestId }, 'Rejected webhook with invalid signature');
      throw fail(400, 'INVALID_SIGNATURE');
    }
    let parsed: ParsedWebhook;
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
      parsed = provider.parseWebhook(rawBody, headers);
    } catch {
      throw fail(400, 'INVALID_JSON');
    }
    return this.processEvents(providerKey, parsed, payload, true, { meta });
  }

  /**
   * Idempotent, transactional event processing. The (provider, event_id) unique
   * key makes replays no-ops; any unexpected error rolls back everything so the
   * provider retries delivery.
   */
  async processEvents(
    providerKey: PaymentProviderKey,
    parsed: ParsedWebhook,
    payload: unknown,
    signatureVerified: boolean,
    opts: { actorUserId?: string; meta: RequestMeta },
  ): Promise<{ duplicate: boolean; status: 'processed' | 'ignored' | 'failed' | 'duplicate' }> {
    return this.tx(opts.meta, opts.actorUserId, async (tx) => {
      const env = this.mode;
      const inserted = await tx.query<{ id: string }>(
        `insert into public.payment_events (provider, environment, event_id, event_type, signature_verified, payload)
         values ($1, $2, $3, $4, $5, $6::jsonb)
         on conflict (provider, event_id) do nothing returning id`,
        [providerKey, env, parsed.eventId, parsed.eventType.slice(0, 100), signatureVerified, JSON.stringify(payload ?? {})],
      );
      const eventRowId = inserted.rows[0]?.id;
      if (!eventRowId) return { duplicate: true, status: 'duplicate' as const };

      const outcomes: ApplyOutcome[] = [];
      for (const event of parsed.events) outcomes.push(await this.applyEvent(tx, providerKey, env, event));
      const status: 'processed' | 'ignored' | 'failed' = outcomes.some((o) => o.outcome === 'failed')
        ? 'failed'
        : outcomes.some((o) => o.outcome === 'applied')
          ? 'processed'
          : 'ignored';
      const notes = outcomes.map((o) => o.note).filter(Boolean).join('; ');
      await tx.query(
        `update public.payment_events set status = $2, error = $3, organization_id = $4, processed_at = now() where id = $1`,
        [eventRowId, status, notes ? notes.slice(0, 1000) : null, outcomes.find((o) => o.orgId)?.orgId ?? null],
      );
      if (status === 'failed') this.d.logger.error({ provider: providerKey, eventId: parsed.eventId, notes }, 'Billing event needs attention');
      return { duplicate: false, status };
    });
  }

  private async findSubscription(tx: Queryable, provider: PaymentProviderKey, ref: SubscriptionRef): Promise<SubscriptionRow | null> {
    const q = async (where: string, params: unknown[]) =>
      (await tx.query<SubscriptionRow>(`select ${SUBSCRIPTION_COLUMNS} from public.subscriptions s where s.provider = $1 and ${where} for update`, [provider, ...params])).rows[0] ?? null;

    let sub: SubscriptionRow | null = null;
    if (ref.providerSubscriptionId) sub = await q('s.provider_subscription_id = $2', [ref.providerSubscriptionId]);
    if (!sub && ref.providerCheckoutId) sub = await q('s.provider_checkout_id = $2', [ref.providerCheckoutId]);
    // Metadata can only CLAIM a subscription not yet linked to any provider subscription.
    if (!sub && ref.voxleadSubscriptionId && UUID_RE.test(ref.voxleadSubscriptionId)) {
      sub = await q('s.id = $2 and s.provider_subscription_id is null', [ref.voxleadSubscriptionId]);
    }
    if (!sub) return null;

    if (ref.providerSubscriptionId && !sub.provider_subscription_id) sub.provider_subscription_id = ref.providerSubscriptionId;
    if (ref.providerCustomerId && !sub.provider_customer_id) sub.provider_customer_id = ref.providerCustomerId;
    await tx.query(
      `update public.subscriptions set provider_subscription_id = $2, provider_customer_id = $3
        where id = $1 and (provider_subscription_id is distinct from $2 or provider_customer_id is distinct from $3)`,
      [sub.id, sub.provider_subscription_id, sub.provider_customer_id],
    );
    return sub;
  }

  private async applyEvent(tx: Queryable, provider: PaymentProviderKey, env: BillingMode, event: BillingEvent): Promise<ApplyOutcome> {
    if (event.type === 'refund.updated') return this.applyRefundUpdate(tx, provider, event);
    const sub = await this.findSubscription(tx, provider, event.ref);
    if (!sub) return { orgId: null, outcome: 'ignored', note: `${event.type}: unknown subscription` };
    const orgId = sub.organization_id;

    switch (event.type) {
      case 'subscription.linked':
        return { orgId, outcome: 'applied' };

      case 'subscription.activated': {
        if (sub.status === 'incomplete' || (sub.status === 'expired' && !sub.current_period_end)) {
          const price = await loadPrice(tx, sub.plan_price_id!);
          const start = event.periodStart ?? new Date();
          const ok = await this.activate(tx, sub, start, event.periodEnd ?? addInterval(start, price.interval));
          return ok ? { orgId, outcome: 'applied' } : { orgId, outcome: 'failed', note: 'DUPLICATE_SUBSCRIPTION: organization already has a paid subscription' };
        }
        if (sub.status === 'active' && event.periodEnd) await this.extendPeriod(tx, sub, event.periodStart ?? null, event.periodEnd);
        return { orgId, outcome: 'ignored', note: 'already active' };
      }

      case 'payment.succeeded':
        return this.applyPaymentSucceeded(tx, provider, env, sub, event);

      case 'payment.failed': {
        if (event.payment) await this.recordFailedPayment(tx, sub, provider, env, event.payment);
        if (sub.status === 'active') {
          const graceEnds = new Date(Date.now() + this.d.config.billing.graceDays * 86_400_000);
          await tx.query(`update public.subscriptions set status = 'past_due', grace_ends_at = coalesce(grace_ends_at, $2) where id = $1`, [sub.id, graceEnds]);
          await addEvent(tx, sub, 'payment_failed', 'active', 'past_due', 'provider', { grace_ends_at: graceEnds.toISOString() });
        } else if (sub.status === 'past_due') {
          await addEvent(tx, sub, 'payment_retry_failed', 'past_due', 'past_due', 'provider');
        } else if (sub.status === 'incomplete') {
          await addEvent(tx, sub, 'checkout_payment_failed', 'incomplete', 'incomplete', 'provider');
        } else {
          return { orgId, outcome: 'ignored', note: `payment.failed in status ${sub.status}` };
        }
        return { orgId, outcome: 'applied' };
      }

      case 'subscription.canceled': {
        if (sub.status === 'incomplete') {
          await tx.query(`update public.subscriptions set status = 'expired', ended_at = now() where id = $1`, [sub.id]);
          return { orgId, outcome: 'applied' };
        }
        if (['trialing', 'active', 'past_due', 'paused'].includes(sub.status)) {
          await tx.query(
            `update public.subscriptions set status = 'canceled', ended_at = now(), canceled_at = coalesce(canceled_at, now()) where id = $1`,
            [sub.id],
          );
          await addEvent(tx, sub, 'canceled', sub.status, 'canceled', 'provider');
          return { orgId, outcome: 'applied' };
        }
        return { orgId, outcome: 'ignored', note: 'already ended' };
      }

      case 'subscription.paused':
        if (sub.status !== 'active') return { orgId, outcome: 'ignored' };
        await tx.query(`update public.subscriptions set status = 'paused', paused_at = now() where id = $1`, [sub.id]);
        await addEvent(tx, sub, 'paused', 'active', 'paused', 'provider');
        return { orgId, outcome: 'applied' };

      case 'subscription.resumed':
        if (sub.status !== 'paused') return { orgId, outcome: 'ignored' };
        await tx.query(`update public.subscriptions set status = 'active', paused_at = null where id = $1`, [sub.id]);
        await addEvent(tx, sub, 'resumed', 'paused', 'active', 'provider');
        return { orgId, outcome: 'applied' };
    }
  }

  /** Makes `sub` the organization's live subscription. Ends any trial it replaces. */
  private async activate(tx: Queryable, sub: SubscriptionRow, start: Date, end: Date): Promise<boolean> {
    const { rows: paid } = await tx.query(
      `select 1 from public.subscriptions
        where organization_id = $1 and id <> $2 and status in ('active', 'past_due', 'paused')`,
      [sub.organization_id, sub.id],
    );
    if (paid.length) {
      await addEvent(tx, sub, 'duplicate_payment', sub.status, sub.status, 'provider', { note: 'Organization already has a paid subscription; refund required.' });
      return false;
    }
    const { rows: trials } = await tx.query<{ id: string }>(
      `update public.subscriptions set status = 'canceled', ended_at = now()
        where organization_id = $1 and id <> $2 and status = 'trialing' returning id`,
      [sub.organization_id, sub.id],
    );
    for (const t of trials) {
      await addEvent(tx, { id: t.id, organization_id: sub.organization_id }, 'superseded', 'trialing', 'canceled', 'system', { replaced_by: sub.id });
    }
    await tx.query(
      `update public.subscriptions
          set status = 'active', current_period_start = $2, current_period_end = $3, grace_ends_at = null, ended_at = null
        where id = $1`,
      [sub.id, start, end],
    );
    await addEvent(tx, sub, 'activated', sub.status, 'active', 'provider', { current_period_end: end.toISOString() });
    sub.status = 'active';
    sub.current_period_start = start;
    sub.current_period_end = end;
    return true;
  }

  private async extendPeriod(tx: Queryable, sub: SubscriptionRow, start: Date | null, end: Date) {
    const newEnd = laterOf(toDate(sub.current_period_end), end)!;
    const newStart = newEnd.getTime() === end.getTime() && start ? start : toDate(sub.current_period_start);
    await tx.query(`update public.subscriptions set current_period_start = $2, current_period_end = $3 where id = $1`, [sub.id, newStart, newEnd]);
    sub.current_period_start = newStart;
    sub.current_period_end = newEnd;
  }

  private async applyPaymentSucceeded(
    tx: Queryable,
    provider: PaymentProviderKey,
    env: BillingMode,
    sub: SubscriptionRow,
    event: Extract<BillingEvent, { type: 'payment.succeeded' }>,
  ): Promise<ApplyOutcome> {
    const orgId = sub.organization_id;
    const { rows: existing } = await tx.query<{ status: string }>(
      `select status from public.subscription_payments where provider = $1 and provider_payment_id = $2 for update`,
      [provider, event.payment.providerPaymentId],
    );
    if (existing[0] && existing[0].status !== 'failed' && existing[0].status !== 'pending') {
      return { orgId, outcome: 'ignored', note: 'payment already recorded' };
    }
    if (!sub.plan_price_id) return { orgId, outcome: 'failed', note: 'subscription has no price' };

    let price = await loadPrice(tx, sub.plan_price_id);
    const previous = sub.status;
    const firstPayment = sub.status === 'incomplete' || (sub.status === 'expired' && !sub.current_period_end);

    if (firstPayment) {
      const start = event.periodStart ?? event.payment.paidAt ?? new Date();
      const ok = await this.activate(tx, sub, start, event.periodEnd ?? addInterval(start, price.interval));
      await this.recordPaidInvoice(tx, sub, price, provider, event, env);
      return ok
        ? { orgId, outcome: 'applied' }
        : { orgId, outcome: 'failed', note: 'DUPLICATE_SUBSCRIPTION: payment recorded but organization already had a paid subscription; refund required' };
    }

    if (event.isProration) {
      await this.recordPaidInvoice(tx, sub, price, provider, event, env);
      await addEvent(tx, sub, 'proration_charged', sub.status, sub.status, 'provider', { amount_minor: event.payment.amountMinor });
      return { orgId, outcome: 'applied' };
    }

    if (!['active', 'past_due', 'paused'].includes(sub.status)) {
      // Money arrived for an ended subscription: record it and flag for review.
      await this.recordPaidInvoice(tx, sub, price, provider, event, env);
      await addEvent(tx, sub, 'payment_after_end', sub.status, sub.status, 'provider', { amount_minor: event.payment.amountMinor });
      return { orgId, outcome: 'failed', note: `payment received for ${sub.status} subscription; review required` };
    }

    // Renewal (or the initial charge arriving after an activation event).
    const currentEnd = toDate(sub.current_period_end);
    const start = event.periodStart ?? currentEnd ?? new Date();
    const end = event.periodEnd ?? addInterval(start, price.interval);
    const advancesPeriod = !currentEnd || end.getTime() > currentEnd.getTime() + 60_000;

    if (advancesPeriod && sub.pending_plan_price_id) {
      const next = await loadPrice(tx, sub.pending_plan_price_id);
      await tx.query(`update public.subscriptions set plan_id = $2, plan_price_id = $3, pending_plan_price_id = null where id = $1`, [sub.id, next.planId, next.id]);
      await this.replaceItem(tx, sub, next);
      await addEvent(tx, sub, 'plan_changed', sub.status, sub.status, 'system', {
        from_plan: price.planKey,
        to_plan: next.planKey,
        from_interval: price.interval,
        to_interval: next.interval,
        effective: 'renewal',
      });
      sub.plan_price_id = next.id;
      sub.pending_plan_price_id = null;
      price = next;
    }
    await tx.query(`update public.subscriptions set status = 'active', grace_ends_at = null where id = $1`, [sub.id]);
    if (advancesPeriod) await this.extendPeriod(tx, sub, start, end);
    await this.recordPaidInvoice(tx, sub, price, provider, { ...event, periodStart: start, periodEnd: end }, env);
    await addEvent(
      tx,
      sub,
      previous === 'past_due' ? 'payment_recovered' : advancesPeriod ? 'renewed' : 'payment_received',
      previous,
      'active',
      'provider',
      { amount_minor: event.payment.amountMinor, current_period_end: (toDate(sub.current_period_end) ?? end).toISOString() },
    );
    return { orgId, outcome: 'applied' };
  }

  /** Creates a paid invoice + succeeded payment (idempotent on provider ids). */
  private async recordPaidInvoice(
    tx: Queryable,
    sub: Pick<SubscriptionRow, 'id' | 'organization_id' | 'plan_price_id'>,
    price: PriceInfo,
    provider: PaymentProviderKey,
    event: { payment: PaymentInfo; periodStart?: Date | null; periodEnd?: Date | null; providerInvoiceId?: string | null; isProration?: boolean },
    env: BillingMode = this.mode,
  ) {
    const amount = event.payment.amountMinor;
    const rate = event.payment.currency === price.currency ? price.taxRateBps : 0;
    const { subtotalMinor, taxMinor, totalMinor } = taxBreakdown(amount, rate);
    const cycle = price.interval === 'year' ? 'annual' : 'monthly';
    const description = event.isProration
      ? `Upgrade to ${price.planName} (${cycle}) — prorated charge`
      : `AI Call Sathi ${price.planName} plan — ${cycle} subscription`;
    const lineDescription =
      event.periodStart && event.periodEnd && !event.isProration
        ? `${description} (${day(event.periodStart)} to ${day(event.periodEnd)})`
        : description;
    const paidAt = event.payment.paidAt ?? new Date();

    const { rows: org } = await tx.query<{ name: string; country_code: string | null }>(
      `select name, country_code from public.organizations where id = $1`,
      [sub.organization_id],
    );
    const snapshot = { organizationName: org[0]?.name, countryCode: org[0]?.country_code ?? null, organizationId: sub.organization_id };

    let invoiceId: string | undefined;
    const inserted = await tx.query<{ id: string }>(
      `insert into public.invoices
         (organization_id, subscription_id, number, status, currency, subtotal_minor, tax_minor, total_minor,
          amount_paid_minor, tax_rate_bps, description, line_items, billing_snapshot, period_start, period_end,
          paid_at, provider, environment, provider_invoice_id)
       values ($1, $2, app.next_invoice_number($3), 'paid', $4, $5, $6, $7, $7, $8, $9, $10::jsonb, $11::jsonb,
               $12, $13, $14, $15, $3, $16)
       on conflict (provider, provider_invoice_id) where provider_invoice_id is not null do nothing
       returning id`,
      [
        sub.organization_id,
        sub.id,
        env,
        event.payment.currency,
        subtotalMinor,
        taxMinor,
        totalMinor,
        rate,
        description,
        JSON.stringify([{ description: lineDescription, quantity: 1, amountMinor: subtotalMinor }]),
        JSON.stringify(snapshot),
        event.isProration ? null : (event.periodStart ?? null),
        event.isProration ? null : (event.periodEnd ?? null),
        paidAt,
        provider,
        event.providerInvoiceId ?? null,
      ],
    );
    invoiceId = inserted.rows[0]?.id;
    if (!invoiceId && event.providerInvoiceId) {
      const { rows } = await tx.query<{ id: string }>(
        `select id from public.invoices where provider = $1 and provider_invoice_id = $2`,
        [provider, event.providerInvoiceId],
      );
      invoiceId = rows[0]?.id;
    }

    await tx.query(
      `insert into public.subscription_payments
         (organization_id, subscription_id, invoice_id, provider, environment, provider_payment_id,
          amount_minor, currency, status, method, paid_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'succeeded', $9, $10)
       on conflict (provider, provider_payment_id) do update
         set status = 'succeeded', invoice_id = excluded.invoice_id, amount_minor = excluded.amount_minor,
             method = coalesce(excluded.method, subscription_payments.method), paid_at = excluded.paid_at,
             failure_code = null, failure_message = null`,
      [sub.organization_id, sub.id, invoiceId ?? null, provider, env, event.payment.providerPaymentId, amount, event.payment.currency, event.payment.method ?? null, paidAt],
    );
  }

  private async recordFailedPayment(tx: Queryable, sub: SubscriptionRow, provider: PaymentProviderKey, env: BillingMode, payment: PaymentInfo) {
    await tx.query(
      `insert into public.subscription_payments
         (organization_id, subscription_id, provider, environment, provider_payment_id, amount_minor, currency,
          status, method, failure_code, failure_message)
       values ($1, $2, $3, $4, $5, $6, $7, 'failed', $8, $9, $10)
       on conflict (provider, provider_payment_id) do nothing`,
      [
        sub.organization_id,
        sub.id,
        provider,
        env,
        payment.providerPaymentId,
        payment.amountMinor,
        payment.currency,
        payment.method ?? null,
        payment.failureCode?.slice(0, 100) ?? null,
        payment.failureMessage?.slice(0, 500) ?? null,
      ],
    );
  }

  private async replaceItem(tx: Queryable, sub: Pick<SubscriptionRow, 'id' | 'organization_id'>, price: PriceInfo) {
    await tx.query(`delete from public.subscription_items where subscription_id = $1`, [sub.id]);
    await tx.query(
      `insert into public.subscription_items (subscription_id, organization_id, plan_price_id, unit_amount_minor, currency)
       values ($1, $2, $3, $4, $5)`,
      [sub.id, sub.organization_id, price.id, price.amountMinor, price.currency],
    );
  }

  private async applyRefundUpdate(
    tx: Queryable,
    provider: PaymentProviderKey,
    event: Extract<BillingEvent, { type: 'refund.updated' }>,
  ): Promise<ApplyOutcome> {
    let { rows } = await tx.query<{ id: string; payment_id: string; status: string; amount_minor: string; organization_id: string }>(
      `select id, payment_id, status, amount_minor, organization_id from public.refunds
        where provider = $1 and provider_refund_id = $2 for update`,
      [provider, event.providerRefundId],
    );
    let refund = rows[0];
    if (!refund) {
      // Refund issued outside VoxLead (e.g. in the provider dashboard).
      const { rows: payments } = await tx.query<{ id: string; organization_id: string; currency: string }>(
        `select id, organization_id, currency from public.subscription_payments where provider = $1 and provider_payment_id = $2`,
        [provider, event.providerPaymentId],
      );
      const payment = payments[0];
      if (!payment) return { orgId: null, outcome: 'ignored', note: 'refund for unknown payment' };
      ({ rows } = await tx.query(
        `insert into public.refunds (organization_id, payment_id, provider, provider_refund_id, amount_minor, currency, status, reason)
         values ($1, $2, $3, $4, $5, $6, 'pending', 'Issued in the payment provider dashboard')
         returning id, payment_id, status, amount_minor, organization_id`,
        [payment.organization_id, payment.id, provider, event.providerRefundId, event.amountMinor, payment.currency],
      ));
      refund = rows[0]!;
    }
    if (refund.status === 'processed' || refund.status === event.status) {
      return { orgId: refund.organization_id, outcome: 'ignored', note: 'refund unchanged' };
    }
    await this.setRefundStatus(tx, refund.id, event.status);
    return { orgId: refund.organization_id, outcome: 'applied' };
  }

  private async setRefundStatus(tx: Queryable, refundId: string, status: 'pending' | 'processed' | 'failed') {
    const { rows } = await tx.query<{ payment_id: string; amount_minor: string; organization_id: string }>(
      `update public.refunds set status = $2, processed_at = case when $2 = 'processed' then now() else processed_at end
        where id = $1 returning payment_id, amount_minor, organization_id`,
      [refundId, status],
    );
    const refund = rows[0]!;
    if (status !== 'processed') return;
    const { rows: payments } = await tx.query<{ subscription_id: string | null; amount_refunded_minor: string; amount_minor: string }>(
      `update public.subscription_payments
          set amount_refunded_minor = least(amount_minor, amount_refunded_minor + $2),
              status = case when amount_refunded_minor + $2 >= amount_minor then 'refunded' else 'partially_refunded' end
        where id = $1
        returning subscription_id, amount_refunded_minor, amount_minor`,
      [refund.payment_id, Number(refund.amount_minor)],
    );
    const payment = payments[0];
    if (payment?.subscription_id) {
      await addEvent(tx, { id: payment.subscription_id, organization_id: refund.organization_id }, 'refunded', null, null, 'provider', {
        refund_id: refundId,
        amount_minor: Number(refund.amount_minor),
      });
    }
  }

  // -------------------------------------------------------------------------
  // Superadmin
  // -------------------------------------------------------------------------

  async refund(actor: { userId: string; meta: RequestMeta }, paymentId: string, input: { amountMinor?: number; reason: string }) {
    return this.tx(actor.meta, actor.userId, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        organization_id: string;
        subscription_id: string | null;
        provider: string;
        environment: BillingMode;
        provider_payment_id: string;
        amount_minor: string;
        amount_refunded_minor: string;
        currency: string;
        status: string;
      }>(
        `select id, organization_id, subscription_id, provider, environment, provider_payment_id, amount_minor,
                amount_refunded_minor, currency, status
           from public.subscription_payments where id = $1 for update`,
        [paymentId],
      );
      const payment = rows[0];
      if (!payment) throw fail(404, 'PAYMENT_NOT_FOUND');
      if (!['succeeded', 'partially_refunded'].includes(payment.status)) throw fail(409, 'INVALID_SUBSCRIPTION_STATE');
      if (payment.environment !== this.mode) throw fail(409, 'ENVIRONMENT_MISMATCH');
      const { rows: pending } = await tx.query<{ total: string }>(
        `select coalesce(sum(amount_minor), 0) as total from public.refunds where payment_id = $1 and status = 'pending'`,
        [paymentId],
      );
      const refundable = Number(payment.amount_minor) - Number(payment.amount_refunded_minor) - Number(pending[0]?.total ?? 0);
      const amount = input.amountMinor ?? refundable;
      if (amount <= 0 || amount > refundable) throw fail(422, 'REFUND_EXCEEDS_PAYMENT');

      const provider = this.provider(payment.provider);
      const result = await this.callProvider(() => provider.refund(payment.provider_payment_id, amount, payment.currency, input.reason));
      const { rows: created } = await tx.query<{ id: string }>(
        `insert into public.refunds
           (organization_id, payment_id, provider, provider_refund_id, amount_minor, currency, status, reason, requested_by)
         values ($1, $2, $3, $4, $5, $6, 'pending', $7, $8) returning id`,
        [payment.organization_id, payment.id, payment.provider, result.providerRefundId, amount, payment.currency, input.reason, actor.userId],
      );
      if (payment.subscription_id) {
        await addEvent(tx, { id: payment.subscription_id, organization_id: payment.organization_id }, 'refund_requested', null, null, 'superadmin', {
          amount_minor: amount,
          reason: input.reason,
        });
      }
      if (result.status === 'processed') await this.setRefundStatus(tx, created[0]!.id, 'processed');
      const { rows: out } = await tx.query(
        `select id, payment_id as "paymentId", provider_refund_id as "providerRefundId", amount_minor::float8 as "amountMinor",
                currency, status, reason, created_at as "createdAt"
           from public.refunds where id = $1`,
        [created[0]!.id],
      );
      return out[0];
    });
  }
}
