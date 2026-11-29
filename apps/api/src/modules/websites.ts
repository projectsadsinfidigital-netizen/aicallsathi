/**
 * Website integration (dashboard): connect websites, verify domain ownership,
 * build forms, configure the chatbot, and read submissions, chats and analytics.
 * Reads run through RLS (websites.read); writes run as the service role after
 * permission and plan checks, attributed to the user in the audit log.
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { WebsiteAnalyticsDTO, WebsiteChatDTO, WebsiteDetailDTO, WebsiteSubmissionDTO, WebsiteVerifyResultDTO } from '@voxlead/shared-types';
import {
  createWebsiteFormSchema,
  createWebsiteSchema,
  isReservedTestDomain,
  updateWebsiteFormSchema,
  updateWebsiteSchema,
  verifyWebsiteSchema,
  websiteAnalyticsQuerySchema,
} from '@voxlead/validation';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';
import { newSiteKey, newVerificationToken, toForm, toWebsite } from '../website/service.js';
import { checkDnsTxt, checkHtmlFile, dnsRecordName, dnsRecordValue, systemDns, VERIFICATION_FILE_PATH } from '../website/verify.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const B = '/organizations/:orgId/websites';
const W = `${B}/:websiteId`;
const TAG = 'Website integration';

const svc = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) =>
  withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });
const audit = (tx: Queryable, orgId: string, action: string, id: string, meta: object) =>
  tx.query(`select app.write_audit_log($1, $2, 'website', $3, $4::jsonb)`, [orgId, action, id, JSON.stringify(meta)]);

async function loadSite(tx: Queryable, orgId: string, websiteId: string): Promise<Row> {
  const r = (await tx.query<Row>(`select * from public.websites where organization_id = $1 and id = $2`, [orgId, websiteId])).rows[0];
  if (!r) throw fail(404, 'WEBSITE_NOT_FOUND');
  return r;
}

function apiBase(ctx: Ctx) {
  return ctx.deps.config.voice.publicApiUrl ?? `${ctx.req.protocol}://${ctx.req.get('host')}`;
}

async function detail(ctx: Ctx, tx: Queryable, r: Row): Promise<WebsiteDetailDTO> {
  const forms = (await tx.query<Row>(`select * from public.website_forms where website_id = $1 and status = 'active' order by created_at`, [r.id])).rows.map(toForm);
  return {
    ...toWebsite(r),
    forms,
    embedSnippet: `<script src="${apiBase(ctx)}/api/v1/widget/v1.js" data-site="${r.site_key}" async></script>`,
    verification: {
      dnsRecordName: dnsRecordName(r.domain),
      dnsRecordValue: dnsRecordValue(r.verification_token),
      fileUrl: `https://${r.domain}${VERIFICATION_FILE_PATH}`,
      fileContent: r.verification_token,
      simulationAllowed: ctx.deps.config.integrationMode === 'mock' && isReservedTestDomain(r.domain),
    },
  };
}

/** The chatbot agent must belong to the organization and be published. */
async function assertPublishedAgent(tx: Queryable, orgId: string, agentId: string) {
  const a = (await tx.query<Row>(`select current_version_id, status from public.agents where organization_id = $1 and id = $2`, [orgId, agentId])).rows[0];
  if (!a) throw fail(422, 'AGENT_NOT_FOUND');
  if (!a.current_version_id || a.status === 'archived') throw fail(422, 'AGENT_NOT_PUBLISHED');
}

const formColumns = (b: Row) => {
  const cols: Record<string, unknown> = {};
  if (b.name !== undefined) cols.name = b.name;
  if (b.fields !== undefined) cols.fields = JSON.stringify(b.fields);
  if (b.submitLabel !== undefined) cols.submit_label = b.submitLabel;
  if (b.successMessage !== undefined) cols.success_message = b.successMessage;
  if (b.consent !== undefined) cols.consent = JSON.stringify(b.consent);
  return cols;
};

export const websiteRoutes = [
  defineRoute({
    method: 'get',
    path: B,
    summary: 'Connected websites',
    tag: TAG,
    permission: 'websites.read',
    responses: { 200: 'WebsiteDTO[]' },
    handler: async (ctx) => {
      const { rows } = await ctx.asUser((tx) => tx.query<Row>(`select * from public.websites where organization_id = $1 order by created_at`, [ctx.org.id]));
      return { data: rows.map(toWebsite) };
    },
  }),
  defineRoute({
    method: 'post',
    path: B,
    summary: 'Connect a website (plan: website_integration, limited by "websites")',
    tag: TAG,
    permission: 'websites.manage',
    requireActiveOrg: true,
    billing: { feature: 'website_integration' },
    body: createWebsiteSchema,
    responses: { 201: 'WebsiteDetailDTO', 402: 'Plan limit reached', 409: 'Domain already connected' },
    handler: async (ctx) => {
      const data = await svc(ctx, async (tx) => {
        const r = (
          await tx.query<Row>(
            `insert into public.websites (organization_id, name, domain, allow_subdomains, site_key, verification_token, created_by) values ($1, $2, $3, $4, $5, $6, $7) returning *`,
            [ctx.org.id, ctx.body.name, ctx.body.domain, ctx.body.allowSubdomains, newSiteKey(), newVerificationToken(), ctx.userId],
          )
        ).rows[0]!;
        await audit(tx, ctx.org.id, 'website.created', r.id, { domain: r.domain });
        return detail(ctx, tx, r);
      });
      return { status: 201, data };
    },
  }),
  defineRoute({
    method: 'get',
    path: W,
    summary: 'A website with its embed snippet, verification steps and forms',
    tag: TAG,
    permission: 'websites.read',
    responses: { 200: 'WebsiteDetailDTO' },
    handler: async (ctx) => ({ data: await ctx.asUser(async (tx) => detail(ctx, tx, await loadSite(tx, ctx.org.id, ctx.params.websiteId!))) }),
  }),
  defineRoute({
    method: 'patch',
    path: W,
    summary: 'Update a website: name, subdomains, status, analytics and chatbot',
    tag: TAG,
    permission: 'websites.manage',
    requireActiveOrg: true,
    billing: { feature: 'website_integration' },
    body: updateWebsiteSchema,
    responses: { 200: 'WebsiteDetailDTO' },
    handler: async (ctx) => {
      const b = ctx.body;
      const features = ctx.req.billingState?.features ?? {};
      if (b.chatbot?.enabled && !features.website_chatbot) throw fail(402, 'FEATURE_NOT_IN_PLAN', { feature: 'website_chatbot' });
      const data = await svc(ctx, async (tx) => {
        const cur = await loadSite(tx, ctx.org.id, ctx.params.websiteId!);
        const agentId = b.chatbot?.agentId !== undefined ? b.chatbot.agentId : cur.chatbot_agent_id;
        if (b.chatbot?.agentId) await assertPublishedAgent(tx, ctx.org.id, b.chatbot.agentId);
        if ((b.chatbot?.enabled ?? cur.chatbot_enabled) && !agentId) throw fail(422, 'CHATBOT_AGENT_REQUIRED');
        const r = (
          await tx.query<Row>(
            `update public.websites set
               name = coalesce($3, name), allow_subdomains = coalesce($4, allow_subdomains), status = coalesce($5, status),
               analytics_enabled = coalesce($6, analytics_enabled), chatbot_enabled = coalesce($7, chatbot_enabled), chatbot_agent_id = $8,
               chatbot_title = coalesce($9, chatbot_title), chatbot_color = coalesce($10, chatbot_color), chatbot_consent = coalesce($11::jsonb, chatbot_consent)
             where organization_id = $1 and id = $2 returning *`,
            [
              ctx.org.id, cur.id, b.name ?? null, b.allowSubdomains ?? null, b.status ?? null, b.analyticsEnabled ?? null, b.chatbot?.enabled ?? null, agentId,
              b.chatbot?.title ?? null, b.chatbot?.color ?? null, b.chatbot?.consent ? JSON.stringify(b.chatbot.consent) : null,
            ],
          )
        ).rows[0]!;
        await audit(tx, ctx.org.id, 'website.updated', r.id, { fields: Object.keys(b) });
        return detail(ctx, tx, r);
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'delete',
    path: W,
    summary: 'Remove a website with its forms, submissions, chats and analytics (leads stay in the CRM)',
    tag: TAG,
    permission: 'websites.manage',
    responses: { 204: 'Removed' },
    handler: async (ctx) => {
      await svc(ctx, async (tx) => {
        const r = await loadSite(tx, ctx.org.id, ctx.params.websiteId!);
        await tx.query(`delete from public.websites where id = $1`, [r.id]);
        await audit(tx, ctx.org.id, 'website.deleted', r.id, { domain: r.domain });
      });
    },
  }),
  defineRoute({
    method: 'post',
    path: `${W}/verify`,
    summary: 'Check domain ownership (DNS TXT record or verification file)',
    tag: TAG,
    permission: 'websites.manage',
    requireActiveOrg: true,
    sensitive: true,
    billing: { feature: 'website_integration' },
    body: verifyWebsiteSchema,
    responses: { 200: 'WebsiteVerifyResultDTO' },
    handler: async (ctx) => {
      const site = await svc(ctx, (tx) => loadSite(tx, ctx.org.id, ctx.params.websiteId!));
      const method = ctx.body.method;
      const dns = ctx.deps.dns ?? systemDns;
      let result: { ok: true } | { ok: false; error: string };
      if (method === 'simulated') {
        if (ctx.deps.config.integrationMode !== 'mock' || !isReservedTestDomain(site.domain)) throw fail(422, 'SIMULATED_VERIFICATION_NOT_ALLOWED');
        result = { ok: true };
      } else if (method === 'dns_txt') {
        result = await checkDnsTxt(dns, site.domain, site.verification_token);
      } else {
        result = await checkHtmlFile(dns, ctx.deps.providerFetch ?? fetch, site.domain, site.verification_token);
      }
      const r = await svc(ctx, async (tx) => {
        const row = (
          await tx.query<Row>(
            `update public.websites set last_check_at = now(), last_check_error = $3,
                    verified_at = case when $3::text is null then coalesce(verified_at, now()) else verified_at end,
                    verification_method = case when $3::text is null then $4 else verification_method end
              where organization_id = $1 and id = $2 returning *`,
            [ctx.org.id, site.id, result.ok ? null : result.error, method],
          )
        ).rows[0]!;
        if (result.ok && !site.verified_at) await audit(tx, ctx.org.id, 'website.verified', row.id, { domain: row.domain, method });
        return row;
      });
      return { data: { verified: !!r.verified_at, method: r.verification_method, error: result.ok ? null : result.error, website: toWebsite(r) } satisfies WebsiteVerifyResultDTO };
    },
  }),

  // ---------------------------------------------------------------- forms
  defineRoute({
    method: 'post',
    path: `${W}/forms`,
    summary: 'Create a website form (plan: website_form_builder)',
    tag: TAG,
    permission: 'websites.manage',
    requireActiveOrg: true,
    billing: { feature: 'website_form_builder' },
    body: createWebsiteFormSchema,
    responses: { 201: 'WebsiteFormDTO' },
    handler: async (ctx) => {
      const form = await svc(ctx, async (tx) => {
        const site = await loadSite(tx, ctx.org.id, ctx.params.websiteId!);
        const b = ctx.body;
        const r = (
          await tx.query<Row>(
            `insert into public.website_forms (organization_id, website_id, name, fields, submit_label, success_message, consent, created_by)
             values ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8) returning *`,
            [ctx.org.id, site.id, b.name, JSON.stringify(b.fields), b.submitLabel, b.successMessage, JSON.stringify(b.consent), ctx.userId],
          )
        ).rows[0]!;
        await audit(tx, ctx.org.id, 'website.form_created', site.id, { formId: r.id, name: r.name });
        return r;
      });
      return { status: 201, data: toForm(form) };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${W}/forms/:formId`,
    summary: 'Update a website form',
    tag: TAG,
    permission: 'websites.manage',
    requireActiveOrg: true,
    billing: { feature: 'website_form_builder' },
    body: updateWebsiteFormSchema,
    responses: { 200: 'WebsiteFormDTO' },
    handler: async (ctx) => {
      const cols = formColumns(ctx.body);
      const keys = Object.keys(cols);
      const sets = keys.map((k, i) => `${k} = $${i + 3}${k === 'fields' || k === 'consent' ? '::jsonb' : ''}`);
      const r = await svc(ctx, async (tx) => {
        const row = (
          await tx.query<Row>(`update public.website_forms set ${sets.join(', ')} where organization_id = $1 and id = $2 and website_id = $${keys.length + 3} and status = 'active' returning *`, [
            ctx.org.id,
            ctx.params.formId,
            ...keys.map((k) => cols[k]),
            ctx.params.websiteId,
          ])
        ).rows[0];
        if (!row) throw fail(404, 'FORM_NOT_FOUND');
        await audit(tx, ctx.org.id, 'website.form_updated', row.website_id, { formId: row.id, fields: keys });
        return row;
      });
      return { data: toForm(r) };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${W}/forms/:formId`,
    summary: 'Archive a website form (it stops accepting submissions)',
    tag: TAG,
    permission: 'websites.manage',
    responses: { 204: 'Archived' },
    handler: async (ctx) => {
      await svc(ctx, async (tx) => {
        const row = (await tx.query<Row>(`update public.website_forms set status = 'archived' where organization_id = $1 and website_id = $2 and id = $3 and status = 'active' returning *`, [ctx.org.id, ctx.params.websiteId, ctx.params.formId])).rows[0];
        if (!row) throw fail(404, 'FORM_NOT_FOUND');
        await audit(tx, ctx.org.id, 'website.form_archived', row.website_id, { formId: row.id });
      });
    },
  }),

  // ---------------------------------------------------------------- activity
  defineRoute({
    method: 'get',
    path: `${W}/submissions`,
    summary: 'Recent form submissions (latest 100)',
    tag: TAG,
    permission: 'websites.read',
    responses: { 200: 'WebsiteSubmissionDTO[]' },
    handler: async (ctx) => {
      const { rows } = await ctx.asUser((tx) =>
        tx.query<Row>(
          `select s.*, f.name as form_name from public.website_form_submissions s join public.website_forms f on f.id = s.form_id
            where s.organization_id = $1 and s.website_id = $2 order by s.received_at desc limit 100`,
          [ctx.org.id, ctx.params.websiteId],
        ),
      );
      return {
        data: rows.map(
          (r): WebsiteSubmissionDTO => ({ id: r.id, formId: r.form_id, formName: r.form_name, status: r.status, leadId: r.lead_id, consentGiven: r.consent_given, data: r.data ?? {}, pageUrl: r.page_url, error: r.error, receivedAt: iso(r.received_at)! }),
        ),
      };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${W}/chats`,
    summary: 'Recent chatbot conversations (latest 50)',
    tag: TAG,
    permission: 'websites.read',
    responses: { 200: 'WebsiteChatDTO[]' },
    handler: async (ctx) => {
      const { rows } = await ctx.asUser((tx) =>
        tx.query<Row>(`select id, status, lead_id, message_count, page_url, transcript, created_at, ended_at from public.website_chat_sessions where organization_id = $1 and website_id = $2 order by created_at desc limit 50`, [ctx.org.id, ctx.params.websiteId]),
      );
      return {
        data: rows.map((r): WebsiteChatDTO => ({ id: r.id, status: r.status, leadId: r.lead_id, messageCount: r.message_count, pageUrl: r.page_url, transcript: r.transcript ?? [], createdAt: iso(r.created_at)!, endedAt: iso(r.ended_at) })),
      };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${W}/analytics`,
    summary: 'Website analytics: visits, sources, forms and conversions (plan: website_analytics)',
    tag: TAG,
    permission: 'websites.read',
    billing: { feature: 'website_analytics' },
    query: websiteAnalyticsQuerySchema,
    responses: { 200: 'WebsiteAnalyticsDTO' },
    handler: async (ctx) => {
      const days = ctx.query.days as number;
      const data = await ctx.asUser(async (tx) => {
        const site = await loadSite(tx, ctx.org.id, ctx.params.websiteId!);
        const tz = (await tx.query<{ tz: string }>(`select coalesce(default_timezone, 'UTC') as tz from public.organizations where id = $1`, [ctx.org.id])).rows[0]?.tz ?? 'UTC';
        const p = [site.id, days, tz];
        const p2 = [site.id, days];
        const since = `now() - make_interval(days => $2::int)`;
        const ev = `public.website_events where website_id = $1 and occurred_at >= ${since}`;
        const t = (
          await tx.query<Row>(
            `select count(*) filter (where event_type = 'page_view')::int as page_views,
                    count(distinct visitor_id) filter (where event_type = 'page_view')::int as visitors,
                    count(*) filter (where event_type = 'form_view')::int as form_views,
                    count(*) filter (where event_type = 'chat_open')::int as chats
               from ${ev}`,
            p2,
          )
        ).rows[0]!;
        const subs = (await tx.query<Row>(`select count(*) filter (where status in ('created', 'duplicate'))::int as submissions, count(*) filter (where status = 'created')::int as created from public.website_form_submissions where website_id = $1 and received_at >= ${since}`, p2)).rows[0]!;
        const chatLeads = (await tx.query<Row>(`select count(*)::int as n from public.website_chat_sessions where website_id = $1 and lead_id is not null and created_at >= ${since}`, p2)).rows[0]!.n as number;
        const daily = (
          await tx.query<Row>(
            `select d::date::text as date,
                    (select count(*) from ${ev} and event_type = 'page_view' and (occurred_at at time zone $3)::date = d::date)::int as page_views,
                    (select count(distinct visitor_id) from ${ev} and event_type = 'page_view' and (occurred_at at time zone $3)::date = d::date)::int as visitors,
                    ((select count(*) from public.website_form_submissions where website_id = $1 and status = 'created' and (received_at at time zone $3)::date = d::date)
                     + (select count(*) from public.website_chat_sessions where website_id = $1 and lead_id is not null and (created_at at time zone $3)::date = d::date))::int as leads
               from generate_series((now() at time zone $3)::date - ($2::int - 1), (now() at time zone $3)::date, interval '1 day') as d`,
            p,
          )
        ).rows;
        const topPages = (await tx.query<Row>(`select path, count(*)::int as views from ${ev} and event_type = 'page_view' and path is not null group by path order by views desc, path limit 10`, p2)).rows;
        const topReferrers = (
          await tx.query<Row>(
            `select referrer_host as host, count(*)::int as visits from ${ev} and event_type = 'page_view' and referrer_host is not null
                and referrer_host <> $3 and referrer_host <> 'www.' || $3 and referrer_host not like '%.' || $3
              group by referrer_host order by visits desc, host limit 10`,
            [...p2, site.domain],
          )
        ).rows;
        const utmSources = (
          await tx.query<Row>(
            `select utm_source as source, count(*) filter (where event_type = 'page_view')::int as visits, count(*) filter (where event_type = 'form_submit')::int as leads
               from ${ev} and utm_source is not null group by utm_source order by visits desc, source limit 10`,
            p2,
          )
        ).rows;
        const forms = (
          await tx.query<Row>(
            `select f.id as form_id, f.name,
                    (select count(*) from ${ev} and event_type = 'form_view' and form_id = f.id)::int as views,
                    (select count(*) from public.website_form_submissions s where s.form_id = f.id and s.status in ('created', 'duplicate') and s.received_at >= ${since})::int as submissions
               from public.website_forms f where f.website_id = $1 order by f.created_at`,
            p2,
          )
        ).rows;
        const leads = (subs.created as number) + chatLeads;
        return {
          days,
          totals: {
            pageViews: t.page_views,
            visitors: t.visitors,
            formViews: t.form_views,
            formSubmissions: subs.submissions,
            chats: t.chats,
            chatLeads,
            leads,
            conversionRate: t.visitors ? Math.round(((subs.submissions + chatLeads) / t.visitors) * 10000) / 10000 : 0,
          },
          daily: daily.map((d) => ({ date: d.date, pageViews: d.page_views, visitors: d.visitors, leads: d.leads })),
          topPages: topPages.map((r) => ({ path: r.path, views: r.views })),
          topReferrers: topReferrers.map((r) => ({ host: r.host, visits: r.visits })),
          utmSources: utmSources.map((r) => ({ source: r.source, visits: r.visits, leads: r.leads })),
          forms: forms.map((r) => ({ formId: r.form_id, name: r.name, views: r.views, submissions: r.submissions })),
        } satisfies WebsiteAnalyticsDTO;
      });
      return { data };
    },
  }),
];
