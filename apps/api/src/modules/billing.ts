import { billingRegionFor, type BillingStateDTO, type PlanCatalogDTO } from '@voxlead/shared-types';
import { changePlanSchema, checkoutSchema, mockOutcomeSchema, startTrialSchema } from '@voxlead/validation';
import type { BillingActor, BillingService } from '../billing/service.js';
import { fetchGoverningSubscription, fetchInvoices, fetchPayments, fetchPlanCatalog, fetchSubscriptionEvents } from '../billing/queries.js';
import { withServiceContext } from '@voxlead/database';
import { HttpError } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';

function billing(ctx: HandlerContext<unknown, unknown>): BillingService {
  if (!ctx.deps.billing) throw new Error('Billing service not initialized');
  return ctx.deps.billing;
}

function actor(ctx: HandlerContext<unknown, unknown>): BillingActor {
  const email = ctx.req.auth?.claims.email;
  return {
    orgId: ctx.org.id,
    userId: ctx.userId,
    email: typeof email === 'string' ? email : null,
    meta: { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') },
  };
}

const BASE = '/organizations/:orgId/billing';

export const billingRoutes = [
  // --- Public: pricing page (active, public plans only; no sign-in) -------------
  defineRoute({
    method: 'get',
    path: '/public/plans',
    summary: 'Public pricing: active public plans with their active prices and entitlements',
    tag: 'Billing',
    auth: false,
    responses: { 200: '{ plans: PlanDTO[], features: PlanFeatureDTO[] }' },
    handler: async (ctx) => {
      ctx.res.setHeader('Cache-Control', 'public, max-age=300');
      return { data: await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId }, (tx) => fetchPlanCatalog(tx)) };
    },
  }),
  // --- Read: every member -----------------------------------------------------
  defineRoute({
    method: 'get',
    path: `${BASE}/state`,
    summary: 'Subscription access state, entitlements and usage (any member)',
    tag: 'Billing',
    permission: 'org.read',
    responses: { 200: 'BillingStateDTO' },
    handler: async (ctx) => {
      const { rows } = await ctx.asUser((tx) =>
        tx.query<{ s: Omit<BillingStateDTO, 'billingMode' | 'pauseEnabled'> }>(`select public.get_billing_state($1) as s`, [ctx.org.id]),
      );
      const { billing: cfg } = ctx.deps.config;
      return { data: { ...rows[0]!.s, billingMode: cfg.mode, pauseEnabled: cfg.allowPause } satisfies BillingStateDTO };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${BASE}/plans`,
    summary: 'Plan catalog with prices for the organization’s billing region',
    tag: 'Billing',
    permission: 'org.read',
    responses: { 200: 'PlanCatalogDTO' },
    handler: async (ctx) => {
      const data = await ctx.asUser(async (tx) => {
        const catalog = await fetchPlanCatalog(tx);
        const { rows } = await tx.query<{ country_code: string | null }>(`select country_code from public.organizations where id = $1`, [ctx.org.id]);
        const region = billingRegionFor(rows[0]?.country_code);
        const mode = ctx.deps.config.billing.mode;
        return {
          ...catalog,
          billingMode: mode,
          region: region ? { currency: region.currency, provider: mode === 'mock' ? 'mock' : region.provider } : null,
        } satisfies PlanCatalogDTO;
      });
      return { data };
    },
  }),

  // --- Read: billing.read -------------------------------------------------------
  defineRoute({
    method: 'get',
    path: `${BASE}/subscription`,
    summary: 'Current subscription and recent lifecycle events',
    tag: 'Billing',
    permission: 'billing.read',
    responses: { 200: '{ subscription: SubscriptionDTO | null, events: SubscriptionEventDTO[] }' },
    handler: async (ctx) => ({
      data: await ctx.asUser(async (tx) => ({
        subscription: await fetchGoverningSubscription(tx, ctx.org.id),
        events: await fetchSubscriptionEvents(tx, ctx.org.id),
      })),
    }),
  }),
  defineRoute({
    method: 'get',
    path: `${BASE}/invoices`,
    summary: 'Subscription invoices',
    tag: 'Billing',
    permission: 'billing.read',
    responses: { 200: 'InvoiceDTO[]' },
    handler: async (ctx) => ({ data: await ctx.asUser((tx) => fetchInvoices(tx, ctx.org.id)) }),
  }),
  defineRoute({
    method: 'get',
    path: `${BASE}/invoices/:invoiceId`,
    summary: 'One invoice',
    tag: 'Billing',
    permission: 'billing.read',
    responses: { 200: 'InvoiceDTO', 404: 'Not found' },
    handler: async (ctx) => {
      const [invoice] = await ctx.asUser((tx) => fetchInvoices(tx, ctx.org.id, ctx.params.invoiceId));
      if (!invoice) throw new HttpError(404, 'NOT_FOUND', 'Invoice not found.');
      return { data: invoice };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${BASE}/payments`,
    summary: 'Payment history',
    tag: 'Billing',
    permission: 'billing.read',
    responses: { 200: 'PaymentDTO[]' },
    handler: async (ctx) => ({ data: await ctx.asUser((tx) => fetchPayments(tx, ctx.org.id)) }),
  }),

  // --- Write: billing.manage ----------------------------------------------------
  defineRoute({
    method: 'post',
    path: `${BASE}/trial`,
    summary: 'Start the free trial (once per organization and per user)',
    tag: 'Billing',
    permission: 'billing.manage',
    requireActiveOrg: true,
    sensitive: true,
    body: startTrialSchema,
    responses: { 201: 'SubscriptionDTO', 409: 'Trial already used', 422: 'Plan has no trial' },
    handler: async (ctx) => {
      const subscription = await ctx.asUser(async (tx) => {
        await tx.query(`select public.start_trial($1, $2)`, [ctx.org.id, ctx.body.planKey]);
        return fetchGoverningSubscription(tx, ctx.org.id);
      });
      return { status: 201, data: subscription };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/checkout`,
    summary: 'Start paying for a plan. Payment is confirmed only by a verified provider webhook.',
    tag: 'Billing',
    permission: 'billing.manage',
    requireActiveOrg: true,
    sensitive: true,
    body: checkoutSchema,
    responses: { 201: 'CheckoutDTO', 409: 'Already subscribed', 422: 'Country required', 503: 'Provider not configured' },
    handler: async (ctx) => ({ status: 201, data: await billing(ctx).checkout(actor(ctx), ctx.body) }),
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/change-plan`,
    summary: 'Upgrade (immediate, prorated) or downgrade (at the next renewal)',
    tag: 'Billing',
    permission: 'billing.manage',
    requireActiveOrg: true,
    sensitive: true,
    body: changePlanSchema,
    responses: { 200: 'PlanChangeResultDTO', 409: 'No active subscription' },
    handler: async (ctx) => ({ data: await billing(ctx).changePlan(actor(ctx), ctx.body) }),
  }),
  defineRoute({
    method: 'delete',
    path: `${BASE}/scheduled-change`,
    summary: 'Cancel a scheduled downgrade',
    tag: 'Billing',
    permission: 'billing.manage',
    sensitive: true,
    responses: { 200: 'SubscriptionDTO', 409: 'Nothing scheduled' },
    handler: async (ctx) => ({ data: await billing(ctx).cancelScheduledChange(actor(ctx)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/cancel`,
    summary: 'Cancel at the end of the paid period (trials end immediately). Data is kept.',
    tag: 'Billing',
    permission: 'billing.manage',
    sensitive: true,
    responses: { 200: 'SubscriptionDTO' },
    handler: async (ctx) => ({ data: await billing(ctx).cancel(actor(ctx)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/resume`,
    summary: 'Withdraw a scheduled cancellation',
    tag: 'Billing',
    permission: 'billing.manage',
    sensitive: true,
    responses: { 200: 'SubscriptionDTO', 409: 'Not cancelling / not supported by provider' },
    handler: async (ctx) => ({ data: await billing(ctx).resume(actor(ctx)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/pause`,
    summary: 'Pause the subscription (only when BILLING_ALLOW_PAUSE=true)',
    tag: 'Billing',
    permission: 'billing.manage',
    sensitive: true,
    responses: { 200: 'SubscriptionDTO', 403: 'Pause not enabled' },
    handler: async (ctx) => ({ data: await billing(ctx).pause(actor(ctx)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/unpause`,
    summary: 'Resume a paused subscription',
    tag: 'Billing',
    permission: 'billing.manage',
    sensitive: true,
    responses: { 200: 'SubscriptionDTO' },
    handler: async (ctx) => ({ data: await billing(ctx).unpause(actor(ctx)) }),
  }),

  // --- Mock mode only: SIMULATED provider outcomes --------------------------------
  defineRoute({
    method: 'post',
    path: `${BASE}/mock/checkouts/:subscriptionId/complete`,
    summary: 'MOCK MODE ONLY — simulate the payment result of a checkout',
    tag: 'Billing (mock)',
    permission: 'billing.manage',
    sensitive: true,
    body: mockOutcomeSchema,
    responses: { 204: 'Processed', 404: 'Not in mock mode / checkout not found' },
    handler: async (ctx) => {
      await billing(ctx).mockCompleteCheckout(actor(ctx), ctx.params.subscriptionId!, ctx.body.outcome);
    },
  }),
  defineRoute({
    method: 'post',
    path: `${BASE}/mock/renewal`,
    summary: 'MOCK MODE ONLY — simulate the next renewal charge',
    tag: 'Billing (mock)',
    permission: 'billing.manage',
    sensitive: true,
    body: mockOutcomeSchema,
    responses: { 204: 'Processed', 404: 'Not in mock mode' },
    handler: async (ctx) => {
      await billing(ctx).mockRenewal(actor(ctx), ctx.body.outcome);
    },
  }),
];
