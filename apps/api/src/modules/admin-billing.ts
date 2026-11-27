import {
  adminSubscriptionsQuerySchema,
  createPlanSchema,
  createPriceSchema,
  refundSchema,
  updateEntitlementsSchema,
  updatePlanSchema,
  updatePriceSchema,
} from '@voxlead/validation';
import { fetchPlanCatalog } from '../billing/queries.js';
import { HttpError } from '../http/errors.js';
import { defineRoute } from '../http/route.js';

/**
 * Superadmin plan & billing management (VoxLead platform staff only).
 * Catalog writes run under the Superadmin's own identity with RLS, so every
 * change is authorized by the database and attributed in the audit log.
 * The Superadmin UI arrives in Phase 10; these endpoints are usable now.
 */
const PLAN_FIELDS = {
  name: 'name',
  description: 'description',
  status: 'status',
  isPublic: 'is_public',
  isCustom: 'is_custom',
  trialDays: 'trial_days',
  sortOrder: 'sort_order',
} as const;

export const adminBillingRoutes = [
  defineRoute({
    method: 'get',
    path: '/admin/billing/plans',
    summary: 'All plans, including archived plans and prices',
    tag: 'Superadmin: billing',
    superadmin: true,
    responses: { 200: '{ plans: PlanDTO[], features: PlanFeatureDTO[] }', 403: 'Not a Superadmin' },
    handler: async ({ asUser }) => ({ data: await asUser((tx) => fetchPlanCatalog(tx, { includeArchived: true })) }),
  }),
  defineRoute({
    method: 'post',
    path: '/admin/billing/plans',
    summary: 'Create a plan',
    tag: 'Superadmin: billing',
    superadmin: true,
    body: createPlanSchema,
    responses: { 201: 'PlanDTO', 409: 'Key taken' },
    handler: async ({ asUser, body }) => {
      const plan = await asUser(async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.plans (key, name, description, is_public, is_custom, trial_days, sort_order)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [body.key, body.name, body.description ?? null, body.isPublic, body.isCustom, body.trialDays, body.sortOrder],
        );
        return (await fetchPlanCatalog(tx, { includeArchived: true, planId: rows[0]!.id })).plans[0];
      });
      return { status: 201, data: plan };
    },
  }),
  defineRoute({
    method: 'patch',
    path: '/admin/billing/plans/:planId',
    summary: 'Edit a plan (name, trial, visibility, archive)',
    tag: 'Superadmin: billing',
    superadmin: true,
    body: updatePlanSchema,
    responses: { 200: 'PlanDTO', 404: 'Not found' },
    handler: async ({ asUser, body, params }) => {
      const sets: string[] = [];
      const values: unknown[] = [params.planId];
      for (const [key, column] of Object.entries(PLAN_FIELDS)) {
        const value = body[key as keyof typeof body];
        if (value !== undefined) {
          values.push(value);
          sets.push(`${column} = $${values.length}`);
        }
      }
      const plan = await asUser(async (tx) => {
        const { rows } = await tx.query(`update public.plans set ${sets.join(', ')} where id = $1 returning id`, values);
        if (!rows[0]) throw new HttpError(404, 'PLAN_NOT_FOUND', 'Plan not found.');
        return (await fetchPlanCatalog(tx, { includeArchived: true, planId: params.planId })).plans[0];
      });
      return { data: plan };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/admin/billing/plans/:planId/prices',
    summary: 'Add a price (optionally archiving the active one). Existing subscribers keep their price.',
    tag: 'Superadmin: billing',
    superadmin: true,
    body: createPriceSchema,
    responses: { 201: 'PlanDTO', 409: 'An active price already exists' },
    handler: async ({ asUser, body, params }) => {
      const plan = await asUser(async (tx) => {
        if (body.replaceActive) {
          await tx.query(
            `update public.plan_prices set status = 'archived'
              where plan_id = $1 and billing_interval = $2 and currency = $3 and status = 'active'`,
            [params.planId, body.interval, body.currency],
          );
        }
        await tx.query(
          `insert into public.plan_prices (plan_id, billing_interval, currency, amount_minor, tax_rate_bps)
           values ($1, $2, $3, $4, $5)`,
          [params.planId, body.interval, body.currency, body.amountMinor, body.taxRateBps],
        );
        return (await fetchPlanCatalog(tx, { includeArchived: true, planId: params.planId })).plans[0];
      });
      return { status: 201, data: plan };
    },
  }),
  defineRoute({
    method: 'patch',
    path: '/admin/billing/prices/:priceId',
    summary: 'Archive or re-activate a price (amounts are immutable)',
    tag: 'Superadmin: billing',
    superadmin: true,
    body: updatePriceSchema,
    responses: { 204: 'Updated', 404: 'Not found' },
    handler: async ({ asUser, body, params }) => {
      const { rows } = await asUser((tx) =>
        tx.query(`update public.plan_prices set status = $2 where id = $1 returning id`, [params.priceId, body.status]),
      );
      if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Price not found.');
    },
  }),
  defineRoute({
    method: 'put',
    path: '/admin/billing/plans/:planId/entitlements',
    summary: 'Set plan features and limits (null limit = unlimited)',
    tag: 'Superadmin: billing',
    superadmin: true,
    body: updateEntitlementsSchema,
    responses: { 200: 'PlanDTO' },
    handler: async ({ asUser, body, params }) => {
      const plan = await asUser(async (tx) => {
        const upsert = (key: string, enabled: boolean, limit: number | null) =>
          tx.query(
            `insert into public.plan_entitlements (plan_id, feature_key, enabled, limit_value) values ($1, $2, $3, $4)
             on conflict (plan_id, feature_key) do update set enabled = excluded.enabled, limit_value = excluded.limit_value`,
            [params.planId, key, enabled, limit],
          );
        for (const [key, enabled] of Object.entries(body.features)) await upsert(key, !!enabled, null);
        for (const [key, limit] of Object.entries(body.limits)) await upsert(key, true, limit ?? null);
        return (await fetchPlanCatalog(tx, { includeArchived: true, planId: params.planId })).plans[0];
      });
      if (!plan) throw new HttpError(404, 'PLAN_NOT_FOUND', 'Plan not found.');
      return { data: plan };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/admin/billing/subscriptions',
    summary: 'Subscriptions across all organizations',
    tag: 'Superadmin: billing',
    superadmin: true,
    query: adminSubscriptionsQuerySchema,
    responses: { 200: 'Subscription summaries' },
    handler: async ({ asUser, query }) => {
      const { rows } = await asUser((tx) =>
        tx.query(
          `select s.id, s.organization_id as "organizationId", o.name as "organizationName", p.key as "planKey",
                  s.status, s.provider, s.environment, s.trial_ends_at as "trialEndsAt",
                  s.current_period_end as "currentPeriodEnd", s.cancel_at_period_end as "cancelAtPeriodEnd",
                  s.created_at as "createdAt"
             from public.subscriptions s
             join public.organizations o on o.id = s.organization_id
             join public.plans p on p.id = s.plan_id
            where ($1::text is null or s.status = $1)
            order by s.created_at desc limit $2`,
          [query.status ?? null, query.limit],
        ),
      );
      return { data: rows };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/admin/billing/payment-events',
    summary: 'Recent provider webhook events (for reconciliation)',
    tag: 'Superadmin: billing',
    superadmin: true,
    responses: { 200: 'Payment events' },
    handler: async ({ asUser }) => {
      const { rows } = await asUser((tx) =>
        tx.query(
          `select id, provider, environment, event_id as "eventId", event_type as "eventType",
                  organization_id as "organizationId", signature_verified as "signatureVerified",
                  status, error, received_at as "receivedAt", processed_at as "processedAt"
             from public.payment_events order by received_at desc limit 100`,
        ),
      );
      return { data: rows };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/admin/billing/payments/:paymentId/refunds',
    summary: 'Refund a subscription payment (full or partial) through its provider',
    tag: 'Superadmin: billing',
    superadmin: true,
    sensitive: true,
    body: refundSchema,
    responses: { 201: 'Refund', 404: 'Payment not found', 422: 'Amount exceeds refundable' },
    handler: async ({ deps, body, params, req, userId }) => {
      if (!deps.billing) throw new Error('Billing service not initialized');
      const refund = await deps.billing.refund(
        { userId, meta: { requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') } },
        params.paymentId!,
        body,
      );
      return { status: 201, data: refund };
    },
  }),
];
