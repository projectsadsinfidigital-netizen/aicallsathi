import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { withServiceContext, type Queryable } from '@voxlead/database';
import { WORKFLOW_TRIGGERS, type CampaignDTO, type ConsentRecordDTO, type WorkflowDTO, type WorkflowStep } from '@voxlead/shared-types';
import {
  addCampaignLeadsSchema,
  appointmentListQuerySchema,
  appointmentStatusSchema,
  bookAppointmentSchema,
  calendarSchema,
  cancelAppointmentSchema,
  createCampaignSchema,
  createWorkflowSchema,
  recordConsentSchema,
  rescheduleAppointmentSchema,
  slotsQuerySchema,
  stopCampaignSchema,
  suppressionSchema,
  updateCalendarSchema,
  updateCampaignSchema,
  updateWorkflowSchema,
  withdrawConsentSchema,
} from '@voxlead/validation';
import { z } from 'zod';
import { APPOINTMENT_SELECT, bookAppointment, freeSlots, toAppointment, toCalendar } from '../automation/appointments.js';
import { CALLING_PROVIDERS, checkVoiceCommunication } from '../automation/guard.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const O = '/organizations/:orgId';
const service = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) =>
  withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });

// =============================================================== compliance
function toConsent(r: Row): ConsentRecordDTO {
  return { id: r.id, contactId: r.contact_id, channel: r.channel, purpose: r.purpose, source: r.source, evidence: r.evidence, policyVersion: r.policy_version, capturedBy: r.captured_by, grantedAt: iso(r.granted_at)!, withdrawnAt: iso(r.withdrawn_at), withdrawnReason: r.withdrawn_reason };
}

/** The contact must be visible to the caller (RLS). */
async function visibleContact(ctx: Ctx, contactId: string) {
  const c = await ctx.asUser(async (tx) => (await tx.query<Row>(`select id from public.contacts where organization_id = $1 and id = $2 and deleted_at is null`, [ctx.org.id, contactId])).rows[0]);
  if (!c) throw fail(404, 'CONTACT_NOT_FOUND');
}

const complianceRoutes = [
  defineRoute({
    method: 'get',
    path: `${O}/contacts/:contactId/consents`,
    summary: 'Consent records for a contact (all channels, including withdrawn)',
    tag: 'Compliance',
    permission: 'leads.read',
    responses: { 200: 'ConsentRecordDTO[]' },
    handler: async (ctx) => {
      await visibleContact(ctx, ctx.params.contactId!);
      const { rows } = await ctx.asUser((tx) => tx.query<Row>(`select * from public.consent_records where contact_id = $1 order by granted_at desc`, [ctx.params.contactId]));
      return { data: rows.map(toConsent) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/contacts/:contactId/consents`,
    summary: 'Record consent with evidence (one active record per channel)',
    tag: 'Compliance',
    permission: 'leads.write',
    requireActiveOrg: true,
    body: recordConsentSchema,
    responses: { 201: 'ConsentRecordDTO', 409: 'Active consent exists' },
    handler: async (ctx) => {
      await visibleContact(ctx, ctx.params.contactId!);
      const r = await service(ctx, async (tx) =>
        (
          await tx.query<Row>(
            `insert into public.consent_records (organization_id, contact_id, channel, purpose, source, evidence, policy_version, captured_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
            [ctx.org.id, ctx.params.contactId, ctx.body.channel, ctx.body.purpose, ctx.body.source, ctx.body.evidence, ctx.body.policyVersion ?? null, ctx.userId],
          )
        ).rows[0],
      );
      return { status: 201, data: toConsent(r!) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/contacts/:contactId/consents/:consentId/withdraw`,
    summary: 'Withdraw consent (kept as evidence with the withdrawal time)',
    tag: 'Compliance',
    permission: 'leads.write',
    body: withdrawConsentSchema,
    responses: { 200: 'ConsentRecordDTO' },
    handler: async (ctx) => {
      await visibleContact(ctx, ctx.params.contactId!);
      const r = await service(ctx, async (tx) =>
        (
          await tx.query<Row>(
            `update public.consent_records set withdrawn_at = now(), withdrawn_reason = $3 where id = $1 and contact_id = $2 and withdrawn_at is null returning *`,
            [ctx.params.consentId, ctx.params.contactId, ctx.body.reason],
          )
        ).rows[0],
      );
      if (!r) throw fail(404, 'CONSENT_NOT_FOUND');
      return { data: toConsent(r) };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/contacts/:contactId/communication-check`,
    summary: 'Preview the pre-call compliance check for a contact and line',
    tag: 'Compliance',
    permission: 'calls.make',
    query: z.object({ providerAccountId: z.uuid() }),
    responses: { 200: 'ComplianceCheckDTO' },
    handler: async (ctx) => {
      await visibleContact(ctx, ctx.params.contactId!);
      const r = await service(ctx, (tx) =>
        checkVoiceCommunication(tx, ctx.deps.config, { orgId: ctx.org.id, contactId: ctx.params.contactId!, toNumber: null, actorUserId: ctx.userId, providerAccountId: ctx.query.providerAccountId, action: 'manual_call', requireConsentRecord: true, context: { preview: true } }),
      );
      return { data: { allowed: r.allowed, reasons: r.reasons, checks: r.checks } };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/suppression-list`,
    summary: 'Numbers and emails that must never be contacted',
    tag: 'Compliance',
    permission: 'compliance.manage',
    responses: { 200: 'SuppressionEntryDTO[]' },
    handler: async ({ asUser, org }) => {
      const { rows } = await asUser((tx) => tx.query<Row>(`select * from public.suppression_list where organization_id = $1 order by created_at desc`, [org.id]));
      return { data: rows.map((r) => ({ id: r.id, channel: r.channel, value: r.value, reason: r.reason, createdAt: iso(r.created_at) })) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/suppression-list`,
    summary: 'Add a phone number (E.164) or email to the suppression list',
    tag: 'Compliance',
    permission: 'compliance.manage',
    body: suppressionSchema,
    responses: { 201: 'Created', 409: 'Already listed' },
    handler: async (ctx) => {
      const value = ctx.body.value.includes('@') ? ctx.body.value.toLowerCase() : ctx.body.value.replace(/[\s()-]/g, '');
      if (!value.includes('@') && !/^\+[1-9]\d{6,14}$/.test(value)) throw fail(422, 'INVALID_PHONE');
      const r = await service(ctx, async (tx) =>
        (await tx.query<Row>(`insert into public.suppression_list (organization_id, channel, value, reason, created_by) values ($1, $2, $3, $4, $5) returning *`, [ctx.org.id, ctx.body.channel, value, ctx.body.reason ?? null, ctx.userId])).rows[0],
      );
      return { status: 201, data: { id: r!.id, channel: r!.channel, value: r!.value, reason: r!.reason, createdAt: iso(r!.created_at) } };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${O}/suppression-list/:entryId`,
    summary: 'Remove a suppression entry',
    tag: 'Compliance',
    permission: 'compliance.manage',
    responses: { 204: 'Removed' },
    handler: async (ctx) => {
      const { rows } = await service(ctx, (tx) => tx.query(`delete from public.suppression_list where id = $1 and organization_id = $2 returning id`, [ctx.params.entryId, ctx.org.id]));
      if (!rows[0]) throw fail(404, 'NOT_FOUND');
    },
  }),
];

// =============================================================== campaigns
const CAMPAIGN_COLS: Record<string, string> = {
  name: 'name', description: 'description', agentId: 'agent_id', providerAccountId: 'provider_account_id', fromNumberId: 'from_number_id', countryCode: 'country_code',
  timezone: 'timezone', windowStart: 'window_start', windowEnd: 'window_end', windowDays: 'window_days', maxAttempts: 'max_attempts', retryDelayMinutes: 'retry_delay_minutes',
  retryOn: 'retry_on', concurrency: 'concurrency', startAt: 'start_at',
};

async function loadCampaign(tx: Queryable, orgId: string, id: string): Promise<CampaignDTO> {
  const r = (
    await tx.query<Row>(
      `select c.*, a.name as agent_name, n.e164, pa.environment,
              (select jsonb_object_agg(status, n) from (select status, count(*)::int n from public.campaign_leads where campaign_id = c.id group by status) s) as counts,
              (select count(*)::int from public.calls where campaign_id = c.id) as call_count
         from public.campaigns c left join public.agents a on a.id = c.agent_id left join public.phone_numbers n on n.id = c.from_number_id
         left join public.provider_accounts pa on pa.id = c.provider_account_id
        where c.organization_id = $1 and c.id = $2`,
      [orgId, id],
    )
  ).rows[0];
  if (!r) throw fail(404, 'CAMPAIGN_NOT_FOUND');
  const counts = (r.counts ?? {}) as Record<string, number>;
  const keys = ['pending', 'in_progress', 'retry_wait', 'completed', 'failed', 'skipped', 'stopped'] as const;
  return {
    id: r.id, name: r.name, description: r.description, agent: r.agent_id ? { id: r.agent_id, name: r.agent_name } : null, providerAccountId: r.provider_account_id,
    fromNumber: r.from_number_id ? { id: r.from_number_id, e164: r.e164 } : null, environment: r.environment ?? null, countryCode: r.country_code, timezone: r.timezone,
    windowStart: String(r.window_start).slice(0, 5), windowEnd: String(r.window_end).slice(0, 5), windowDays: r.window_days, maxAttempts: r.max_attempts,
    retryDelayMinutes: r.retry_delay_minutes, retryOn: r.retry_on, concurrency: r.concurrency, status: r.status, startAt: iso(r.start_at), startedAt: iso(r.started_at),
    stoppedAt: iso(r.stopped_at), stopReason: r.stop_reason,
    stats: { ...(Object.fromEntries(keys.map((k) => [k, counts[k] ?? 0])) as Record<(typeof keys)[number], number>), total: Object.values(counts).reduce((a, b) => a + b, 0), calls: r.call_count },
    createdAt: iso(r.created_at)!,
  };
}

/** Agent published, line on the account, account connected & a calling provider. */
async function validateCampaignRefs(tx: Queryable, orgId: string, v: { agentId?: string; providerAccountId?: string; fromNumberId?: string }) {
  if (v.agentId && !(await tx.query(`select 1 from public.agents where id = $1 and organization_id = $2 and status = 'published'`, [v.agentId, orgId])).rows[0]) throw fail(409, 'AGENT_NOT_PUBLISHED');
  if (v.providerAccountId) {
    const acc = (await tx.query<Row>(`select provider, status from public.provider_accounts where id = $1 and organization_id = $2`, [v.providerAccountId, orgId])).rows[0];
    if (!acc || acc.status !== 'connected') throw fail(409, 'INTEGRATION_NOT_CONNECTED');
    if (!CALLING_PROVIDERS.includes(acc.provider)) throw fail(422, 'PROVIDER_CALLING_NOT_AVAILABLE');
  }
  if (v.fromNumberId && v.providerAccountId && !(await tx.query(`select 1 from public.phone_numbers where id = $1 and provider_account_id = $2 and status = 'active' and voice_enabled`, [v.fromNumberId, v.providerAccountId])).rows[0]) {
    throw fail(422, 'INVALID_FROM_NUMBER');
  }
}

const CAMPAIGN_GATE = { permission: 'campaigns.manage', requireActiveOrg: true, billing: { feature: 'campaign_management' } } as const;

const campaignRoutes = [
  defineRoute({
    method: 'get',
    path: `${O}/campaigns`,
    summary: 'Campaigns with progress',
    tag: 'Campaigns',
    permission: 'calls.read',
    responses: { 200: 'CampaignDTO[]' },
    handler: async ({ asUser, org }) => ({
      data: await asUser(async (tx) => {
        const ids = (await tx.query<{ id: string }>(`select id from public.campaigns where organization_id = $1 order by created_at desc limit 200`, [org.id])).rows;
        return Promise.all(ids.map((r) => loadCampaign(tx, org.id, r.id)));
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${O}/campaigns`,
    summary: 'Create a draft campaign (it never dials until started)',
    tag: 'Campaigns',
    ...CAMPAIGN_GATE,
    body: createCampaignSchema,
    responses: { 201: 'CampaignDTO' },
    handler: async (ctx) => ({
      status: 201,
      data: await service(ctx, async (tx) => {
        const b = ctx.body;
        await validateCampaignRefs(tx, ctx.org.id, b);
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.campaigns (organization_id, name, description, agent_id, provider_account_id, from_number_id, country_code, timezone, window_start, window_end, window_days,
                                         max_attempts, retry_delay_minutes, retry_on, concurrency, start_at, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) returning id`,
          [ctx.org.id, b.name, b.description ?? null, b.agentId, b.providerAccountId, b.fromNumberId, b.countryCode, b.timezone, b.windowStart, b.windowEnd, b.windowDays, b.maxAttempts, b.retryDelayMinutes, b.retryOn, b.concurrency, b.startAt ?? null, ctx.userId],
        );
        return loadCampaign(tx, ctx.org.id, rows[0]!.id);
      }),
    }),
  }),
  defineRoute({
    method: 'get',
    path: `${O}/campaigns/:campaignId`,
    summary: 'Campaign with progress',
    tag: 'Campaigns',
    permission: 'calls.read',
    responses: { 200: 'CampaignDTO' },
    handler: async ({ asUser, org, params }) => ({ data: await asUser((tx) => loadCampaign(tx, org.id, params.campaignId!)) }),
  }),
  defineRoute({
    method: 'patch',
    path: `${O}/campaigns/:campaignId`,
    summary: 'Edit a draft or paused campaign',
    tag: 'Campaigns',
    ...CAMPAIGN_GATE,
    body: updateCampaignSchema,
    responses: { 200: 'CampaignDTO', 409: 'Not editable' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const c = await loadCampaign(tx, ctx.org.id, ctx.params.campaignId!);
        if (!['draft', 'paused'].includes(c.status)) throw fail(409, 'CAMPAIGN_NOT_EDITABLE');
        await validateCampaignRefs(tx, ctx.org.id, { agentId: ctx.body.agentId, providerAccountId: ctx.body.providerAccountId ?? (ctx.body.fromNumberId ? c.providerAccountId : undefined), fromNumberId: ctx.body.fromNumberId });
        const sets: string[] = [];
        const values: unknown[] = [c.id];
        const body = ctx.body as Record<string, unknown>;
        for (const [k, col] of Object.entries(CAMPAIGN_COLS)) if (body[k] !== undefined) (values.push(body[k]), sets.push(`${col} = $${values.length}`));
        if (!sets.length) return c;
        await tx.query(`update public.campaigns set ${sets.join(', ')} where id = $1`, values);
        const updated = await loadCampaign(tx, ctx.org.id, c.id);
        if (updated.windowEnd <= updated.windowStart) throw fail(422, 'VALIDATION_FAILED');
        return updated;
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${O}/campaigns/:campaignId/leads`,
    summary: 'Add leads by id or filter. Adding leads never dials them by itself.',
    tag: 'Campaigns',
    ...CAMPAIGN_GATE,
    body: addCampaignLeadsSchema,
    responses: { 200: '{ added }' },
    handler: async (ctx) => {
      // Selection under the caller's RLS: only leads they can see.
      const ids = await ctx.asUser(async (tx) => {
        const params: unknown[] = [ctx.org.id];
        const conds = ['l.organization_id = $1', 'l.deleted_at is null'];
        const add = (sql: string, v: unknown) => (params.push(v), conds.push(sql.replace('?', `$${params.length}`)));
        if (ctx.body.leadIds?.length) add('l.id = any (?::uuid[])', ctx.body.leadIds);
        if (ctx.body.filter?.stageIds?.length) add('l.stage_id = any (?::uuid[])', ctx.body.filter.stageIds);
        if (ctx.body.filter?.tagId) add('exists (select 1 from public.lead_tag_links x where x.lead_id = l.id and x.tag_id = ?)', ctx.body.filter.tagId);
        if (ctx.body.filter?.assignedTo) add('l.assigned_to = ?', ctx.body.filter.assignedTo);
        return (await tx.query<{ id: string }>(`select l.id from public.leads l where ${conds.join(' and ')} limit 5000`, params)).rows.map((r) => r.id);
      });
      const added = await service(ctx, async (tx) => {
        const c = await loadCampaign(tx, ctx.org.id, ctx.params.campaignId!);
        if (['completed', 'stopped'].includes(c.status)) throw fail(409, 'CAMPAIGN_INVALID_STATE');
        const { rows } = await tx.query(
          `insert into public.campaign_leads (organization_id, campaign_id, lead_id) select $1, $2, unnest($3::uuid[]) on conflict (campaign_id, lead_id) do nothing returning id`,
          [ctx.org.id, c.id, ids],
        );
        return rows.length;
      });
      return { data: { added, matched: ids.length } };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/campaigns/:campaignId/leads`,
    summary: 'Campaign leads with attempt status',
    tag: 'Campaigns',
    permission: 'calls.read',
    query: z.object({ status: z.string().max(20).optional() }),
    responses: { 200: 'CampaignLeadDTO[]' },
    handler: async ({ asUser, org, params, query }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(
          `select cl.*, ct.first_name, ct.last_name, ct.email, ct.phone from public.campaign_leads cl
             join public.leads l on l.id = cl.lead_id join public.contacts ct on ct.id = l.contact_id
            where cl.organization_id = $1 and cl.campaign_id = $2 and ($3::text is null or cl.status = $3) order by cl.added_at limit 500`,
          [org.id, params.campaignId, query.status ?? null],
        ),
      );
      return {
        data: rows.map((r) => ({
          id: r.id, leadId: r.lead_id, leadName: [r.first_name, r.last_name].filter(Boolean).join(' ') || r.email || r.phone || 'Lead', phone: r.phone, status: r.status,
          attempts: r.attempts, nextAttemptAt: iso(r.next_attempt_at), lastCallId: r.last_call_id, lastOutcome: r.last_outcome, skipReasons: r.skip_reasons,
        })),
      };
    },
  }),
  ...(['start', 'pause', 'resume', 'stop'] as const).map((action) =>
    defineRoute({
      method: 'post',
      path: `${O}/campaigns/:campaignId/${action}`,
      summary: { start: 'Start (or schedule) the campaign — the only way it dials', pause: 'Pause dialing', resume: 'Resume dialing', stop: 'Stop for good (pending leads are released)' }[action],
      tag: 'Campaigns',
      ...CAMPAIGN_GATE,
      body: stopCampaignSchema,
      responses: { 200: 'CampaignDTO', 409: 'Invalid state' },
      handler: async (ctx) => ({
        data: await service(ctx, async (tx) => {
          const c = await loadCampaign(tx, ctx.org.id, ctx.params.campaignId!);
          const allowed: Record<string, string[]> = { start: ['draft'], pause: ['running', 'scheduled'], resume: ['paused'], stop: ['draft', 'scheduled', 'running', 'paused'] };
          if (!allowed[action]!.includes(c.status)) throw fail(409, 'CAMPAIGN_INVALID_STATE');
          if ((action === 'start' || action === 'resume')) {
            if (c.stats.total === 0) throw fail(409, 'CAMPAIGN_HAS_NO_LEADS');
            await validateCampaignRefs(tx, ctx.org.id, { agentId: c.agent?.id, providerAccountId: c.providerAccountId, fromNumberId: c.fromNumber?.id });
          }
          if (action === 'stop') {
            await tx.query(`update public.campaign_leads set status = 'stopped' where campaign_id = $1 and status in ('pending','retry_wait')`, [c.id]);
            await tx.query(`update public.campaigns set status = 'stopped', stopped_at = now(), stop_reason = $2 where id = $1`, [c.id, ctx.body.reason ?? 'Stopped by user']);
          } else {
            const next = action === 'pause' ? 'paused' : c.startAt && new Date(c.startAt) > new Date() ? 'scheduled' : 'running';
            await tx.query(`update public.campaigns set status = $2, started_at = case when $2 = 'running' then coalesce(started_at, now()) else started_at end, created_by = case when $3 then $4 else created_by end where id = $1`, [
              c.id,
              next,
              action !== 'pause',
              ctx.userId,
            ]);
          }
          await tx.query(`select app.write_audit_log($1, $2, 'campaign', $3, $4::jsonb)`, [ctx.org.id, `campaign.${action}ed`.replace('stoped', 'stopped').replace('starteded', 'started'), c.id, JSON.stringify({ name: c.name })]);
          return loadCampaign(tx, ctx.org.id, c.id);
        }),
      }),
    }),
  ),
  defineRoute({
    method: 'post',
    path: `${O}/campaigns/emergency-stop`,
    summary: 'EMERGENCY STOP — immediately stop every campaign in the organization',
    tag: 'Campaigns',
    permission: 'campaigns.manage',
    sensitive: true,
    body: stopCampaignSchema,
    responses: { 200: '{ stopped }' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `update public.campaigns set status = 'stopped', stopped_at = now(), stop_reason = $2 where organization_id = $1 and status in ('draft','scheduled','running','paused') returning id`,
          [ctx.org.id, `EMERGENCY STOP: ${ctx.body.reason ?? 'no reason given'}`],
        );
        await tx.query(`update public.campaign_leads set status = 'stopped' where organization_id = $1 and status in ('pending','retry_wait')`, [ctx.org.id]);
        await tx.query(`select app.write_audit_log($1, 'campaign.emergency_stop', 'organization', $1, $2::jsonb)`, [ctx.org.id, JSON.stringify({ stopped: rows.length, reason: ctx.body.reason ?? null })]);
        return { stopped: rows.length };
      }),
    }),
  }),
];

// =============================================================== workflows
const triggerInfo = (t: string) => WORKFLOW_TRIGGERS.find((x) => x.type === t);
/** Branching or outbound webhooks need the workflow_advanced feature. */
const needsAdvanced = (steps: WorkflowStep[]): boolean => steps.some((s) => s.type === 'condition' || (s.type === 'action' && s.action === 'webhook'));

async function loadWorkflow(tx: Queryable, ctx: Ctx, id: string): Promise<WorkflowDTO> {
  const r = (
    await tx.query<Row>(
      `select w.*, v.version, v.definition as published_definition,
              (select count(*)::int from public.workflow_executions e where e.workflow_id = w.id) as runs,
              (select count(*)::int from public.workflow_executions e where e.workflow_id = w.id and e.status = 'failed') as failed,
              (select max(started_at) from public.workflow_executions e where e.workflow_id = w.id) as last_run
         from public.workflows w left join public.workflow_versions v on v.id = w.current_version_id where w.organization_id = $1 and w.id = $2`,
      [ctx.org.id, id],
    )
  ).rows[0];
  if (!r) throw fail(404, 'WORKFLOW_NOT_FOUND');
  const base = ctx.deps.config.voice.publicApiUrl ?? `${ctx.req.protocol}://${ctx.req.get('host')}`;
  return {
    id: r.id, name: r.name, description: r.description, status: r.status, triggerType: r.trigger_type, draftDefinition: r.draft_definition, currentVersion: r.version ?? null,
    hasUnpublishedChanges: !r.published_definition || JSON.stringify(r.published_definition) !== JSON.stringify(r.draft_definition),
    webhookUrl: r.trigger_type === 'webhook.received' ? `${base}/api/v1/webhooks/workflows/${r.id}` : null,
    stats: { runs: r.runs, failed: r.failed, lastRunAt: iso(r.last_run) }, createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!,
  };
}

const WF_GATE = { permission: 'workflows.manage', requireActiveOrg: true, billing: { feature: 'workflow_basic' } } as const;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

const workflowRoutes = [
  defineRoute({
    method: 'get',
    path: `${O}/workflows`,
    summary: 'Workflows',
    tag: 'Workflows',
    permission: 'workflows.manage',
    responses: { 200: 'WorkflowDTO[]' },
    handler: async (ctx) => ({
      data: await ctx.asUser(async (tx) => {
        const ids = (await tx.query<{ id: string }>(`select id from public.workflows where organization_id = $1 and status <> 'archived' order by updated_at desc`, [ctx.org.id])).rows;
        return Promise.all(ids.map((r) => loadWorkflow(tx, ctx, r.id)));
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${O}/workflows`,
    summary: 'Create a draft workflow (returns a one-time webhook token for webhook triggers)',
    tag: 'Workflows',
    ...WF_GATE,
    body: createWorkflowSchema,
    responses: { 201: 'WorkflowDTO & { webhookToken? }' },
    handler: async (ctx) => {
      if (!triggerInfo(ctx.body.triggerType)?.available) throw fail(422, 'TRIGGER_NOT_AVAILABLE');
      const token = ctx.body.triggerType === 'webhook.received' ? randomBytes(24).toString('base64url') : null;
      const wf = await service(ctx, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.workflows (organization_id, name, description, trigger_type, draft_definition, webhook_secret_hash, created_by) values ($1, $2, $3, $4, $5::jsonb, $6, $7) returning id`,
          [ctx.org.id, ctx.body.name, ctx.body.description ?? null, ctx.body.triggerType, JSON.stringify(ctx.body.definition), token ? hashToken(token) : null, ctx.userId],
        );
        return loadWorkflow(tx, ctx, rows[0]!.id);
      });
      return { status: 201, data: { ...wf, ...(token ? { webhookToken: token } : {}) } };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/workflows/:workflowId`,
    summary: 'Workflow',
    tag: 'Workflows',
    permission: 'workflows.manage',
    responses: { 200: 'WorkflowDTO' },
    handler: async (ctx) => ({ data: await ctx.asUser((tx) => loadWorkflow(tx, ctx, ctx.params.workflowId!)) }),
  }),
  defineRoute({
    method: 'patch',
    path: `${O}/workflows/:workflowId`,
    summary: 'Edit the draft (publish to make it live)',
    tag: 'Workflows',
    ...WF_GATE,
    body: updateWorkflowSchema,
    responses: { 200: 'WorkflowDTO' },
    handler: async (ctx) => {
      if (ctx.body.triggerType && !triggerInfo(ctx.body.triggerType)?.available) throw fail(422, 'TRIGGER_NOT_AVAILABLE');
      return {
        data: await service(ctx, async (tx) => {
          await loadWorkflow(tx, ctx, ctx.params.workflowId!);
          await tx.query(
            `update public.workflows set name = coalesce($2, name), description = case when $3 then $4 else description end, trigger_type = coalesce($5, trigger_type), draft_definition = coalesce($6::jsonb, draft_definition) where id = $1`,
            [ctx.params.workflowId, ctx.body.name ?? null, ctx.body.description !== undefined, ctx.body.description ?? null, ctx.body.triggerType ?? null, ctx.body.definition ? JSON.stringify(ctx.body.definition) : null],
          );
          return loadWorkflow(tx, ctx, ctx.params.workflowId!);
        }),
      };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/workflows/:workflowId/publish`,
    summary: 'Publish the draft as a new version and activate it',
    tag: 'Workflows',
    ...WF_GATE,
    responses: { 200: 'WorkflowDTO', 402: 'Branching/webhooks need workflow_advanced' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const wf = await loadWorkflow(tx, ctx, ctx.params.workflowId!);
        if (!wf.draftDefinition.steps.length) throw fail(422, 'WORKFLOW_INVALID', { problem: 'Add at least one step' });
        if (needsAdvanced(wf.draftDefinition.steps)) {
          const ent = (await tx.query<{ e: any }>(`select app.organization_entitlements($1) as e`, [ctx.org.id])).rows[0]!.e;
          if (!ent.features.workflow_advanced) throw fail(402, 'FEATURE_NOT_IN_PLAN', { feature: 'workflow_advanced' });
        }
        const next = (await tx.query<{ v: number }>(`select coalesce(max(version), 0) + 1 as v from public.workflow_versions where workflow_id = $1`, [wf.id])).rows[0]!.v;
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.workflow_versions (organization_id, workflow_id, version, trigger_type, definition, published_by) values ($1, $2, $3, $4, $5::jsonb, $6) returning id`,
          [ctx.org.id, wf.id, next, wf.triggerType, JSON.stringify(wf.draftDefinition), ctx.userId],
        );
        await tx.query(`update public.workflows set current_version_id = $2, status = 'active' where id = $1`, [wf.id, rows[0]!.id]);
        await tx.query(`select app.write_audit_log($1, 'workflow.published', 'workflow', $2, $3::jsonb)`, [ctx.org.id, wf.id, JSON.stringify({ version: next })]);
        return loadWorkflow(tx, ctx, wf.id);
      }),
    }),
  }),
  ...(['pause', 'resume', 'archive'] as const).map((action) =>
    defineRoute({
      method: 'post',
      path: `${O}/workflows/:workflowId/${action}`,
      summary: `${action[0]!.toUpperCase()}${action.slice(1)} the workflow`,
      tag: 'Workflows',
      permission: 'workflows.manage',
      requireActiveOrg: true,
      responses: { 200: 'WorkflowDTO' },
      handler: async (ctx) => ({
        data: await service(ctx, async (tx) => {
          const wf = await loadWorkflow(tx, ctx, ctx.params.workflowId!);
          if (action === 'resume' && !wf.currentVersion) throw fail(409, 'WORKFLOW_NOT_PUBLISHED');
          await tx.query(`update public.workflows set status = $2 where id = $1`, [wf.id, { pause: 'paused', resume: 'active', archive: 'archived' }[action]]);
          if (action === 'archive') await tx.query(`update public.workflow_executions set status = 'canceled', finished_at = now() where workflow_id = $1 and status in ('running','waiting')`, [wf.id]);
          return loadWorkflow(tx, ctx, wf.id);
        }),
      }),
    }),
  ),
  defineRoute({
    method: 'get',
    path: `${O}/workflows/:workflowId/executions`,
    summary: 'Recent executions with step logs',
    tag: 'Workflows',
    permission: 'workflows.manage',
    responses: { 200: 'WorkflowExecutionDTO[]' },
    handler: async (ctx) => {
      const data = await ctx.asUser(async (tx) => {
        const execs = (
          await tx.query<Row>(
            `select e.*, v.version from public.workflow_executions e join public.workflow_versions v on v.id = e.version_id
              where e.organization_id = $1 and e.workflow_id = $2 order by e.started_at desc limit 50`,
            [ctx.org.id, ctx.params.workflowId],
          )
        ).rows;
        const logs = execs.length ? (await tx.query<Row>(`select * from public.workflow_execution_logs where execution_id = any ($1::uuid[]) order by created_at`, [execs.map((e) => e.id)])).rows : [];
        return execs.map((e) => ({
          id: e.id, version: e.version, status: e.status, leadId: e.lead_id, eventType: e.context?.event?.type ?? null, resumeAt: iso(e.resume_at), error: e.error,
          startedAt: iso(e.started_at)!, finishedAt: iso(e.finished_at),
          logs: logs.filter((l) => l.execution_id === e.id).map((l) => ({ stepId: l.step_id, stepType: l.step_type, status: l.status, message: l.message, createdAt: iso(l.created_at)! })),
        }));
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/webhooks/workflows/:workflowId',
    summary: 'External webhook trigger (token query parameter or X-VoxLead-Token header)',
    tag: 'Workflows',
    auth: false,
    sensitive: true,
    body: z.record(z.string(), z.unknown()),
    responses: { 202: 'Accepted', 403: 'Bad token' },
    handler: async (ctx) => {
      const token = String(ctx.req.get('x-voxlead-token') ?? ctx.req.query.token ?? '');
      const ok = await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId }, async (tx) => {
        const wf = (await tx.query<Row>(`select id, organization_id, webhook_secret_hash, status, trigger_type from public.workflows where id = $1`, [ctx.params.workflowId])).rows[0];
        if (!wf?.webhook_secret_hash || wf.trigger_type !== 'webhook.received' || !token) return false;
        const a = Buffer.from(hashToken(token));
        const b = Buffer.from(wf.webhook_secret_hash);
        if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
        if (wf.status === 'active') {
          const payload = JSON.stringify(ctx.body).length <= 32_000 ? ctx.body : { truncated: true };
          await tx.query(`select app.emit_automation_event($1, 'webhook.received', null, $2, $3::jsonb)`, [wf.organization_id, wf.id, JSON.stringify(payload)]);
        }
        return true;
      });
      if (!ok) throw fail(403, 'FORBIDDEN');
      return { status: 202, data: { accepted: true } };
    },
  }),
];

// =============================================================== appointments
const CAL_GATE = { permission: 'calendars.manage', requireActiveOrg: true, billing: { feature: 'crm_basic' } } as const;

const appointmentRoutes = [
  defineRoute({
    method: 'get',
    path: `${O}/calendars`,
    summary: 'Calendars',
    tag: 'Appointments',
    permission: 'org.read',
    responses: { 200: 'CalendarDTO[]' },
    handler: async ({ asUser, org }) => {
      const { rows } = await asUser((tx) => tx.query<Row>(`select c.*, p.full_name as owner_name, p.email as owner_email from public.calendars c left join public.profiles p on p.id = c.owner_user_id where c.organization_id = $1 order by c.name`, [org.id]));
      return { data: rows.map(toCalendar) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/calendars`,
    summary: 'Create a calendar with working hours',
    tag: 'Appointments',
    ...CAL_GATE,
    body: calendarSchema,
    responses: { 201: 'CalendarDTO' },
    handler: async (ctx) => {
      const b = ctx.body;
      const r = await service(ctx, async (tx) => {
        if (b.ownerUserId && !(await tx.query(`select 1 from public.organization_members where organization_id = $1 and user_id = $2 and status = 'active'`, [ctx.org.id, b.ownerUserId])).rows[0]) throw fail(422, 'INVALID_ASSIGNEE');
        return (await tx.query<Row>(`insert into public.calendars (organization_id, name, owner_user_id, timezone, working_hours, slot_minutes, buffer_minutes, active) values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8) returning *`, [ctx.org.id, b.name, b.ownerUserId ?? null, b.timezone, JSON.stringify(b.workingHours), b.slotMinutes, b.bufferMinutes, b.active])).rows[0];
      });
      return { status: 201, data: toCalendar(r!) };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${O}/calendars/:calendarId`,
    summary: 'Update a calendar (existing appointments are kept)',
    tag: 'Appointments',
    ...CAL_GATE,
    body: updateCalendarSchema,
    responses: { 200: 'CalendarDTO' },
    handler: async (ctx) => {
      const b = ctx.body;
      const map: Record<string, [string, unknown]> = { name: ['name', b.name], ownerUserId: ['owner_user_id', b.ownerUserId], timezone: ['timezone', b.timezone], workingHours: ['working_hours', b.workingHours ? JSON.stringify(b.workingHours) : undefined], slotMinutes: ['slot_minutes', b.slotMinutes], bufferMinutes: ['buffer_minutes', b.bufferMinutes], active: ['active', b.active] };
      const sets: string[] = [];
      const values: unknown[] = [ctx.params.calendarId, ctx.org.id];
      for (const [col, v] of Object.values(map)) if (v !== undefined) (values.push(v), sets.push(`${col} = $${values.length}`));
      const r = await service(ctx, async (tx) => (await tx.query<Row>(`update public.calendars set ${sets.join(', ')} where id = $1 and organization_id = $2 returning *`, values)).rows[0]);
      if (!r) throw fail(404, 'CALENDAR_NOT_FOUND');
      return { data: toCalendar(r) };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/calendars/:calendarId/slots`,
    summary: 'Free slots on a date (calendar timezone)',
    tag: 'Appointments',
    permission: 'org.read',
    query: slotsQuerySchema,
    responses: { 200: '{ startsAt, endsAt }[]' },
    handler: async (ctx) => {
      const data = await service(ctx, async (tx) => {
        const cal = (await tx.query<Row>(`select * from public.calendars where id = $1 and organization_id = $2 and active`, [ctx.params.calendarId, ctx.org.id])).rows[0];
        if (!cal) throw fail(404, 'CALENDAR_NOT_FOUND');
        return freeSlots(tx, cal, ctx.query.date, ctx.query.durationMinutes);
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/appointments`,
    summary: 'Appointments (for leads you can see)',
    tag: 'Appointments',
    permission: 'org.read',
    query: appointmentListQuerySchema,
    responses: { 200: 'AppointmentDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(
          `${APPOINTMENT_SELECT} where a.organization_id = $1 and ($2::timestamptz is null or a.ends_at >= $2) and ($3::timestamptz is null or a.starts_at < $3)
             and ($4::uuid is null or a.calendar_id = $4) and ($5::uuid is null or a.lead_id = $5) and ($6::text is null or a.status = $6)
           order by a.starts_at limit 500`,
          [org.id, query.from ?? null, query.to ?? null, query.calendarId ?? null, query.leadId ?? null, query.status ?? null],
        ),
      );
      return { data: rows.map(toAppointment) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/appointments`,
    summary: 'Book an appointment — confirmed only if the slot is actually reserved',
    tag: 'Appointments',
    permission: 'appointments.manage',
    requireActiveOrg: true,
    billing: { feature: 'crm_basic' },
    body: bookAppointmentSchema,
    responses: { 201: 'AppointmentDTO', 409: 'SLOT_UNAVAILABLE', 422: 'Outside working hours / past' },
    handler: async (ctx) => {
      if (ctx.body.leadId) {
        const visible = await ctx.asUser(async (tx) => (await tx.query(`select 1 from public.leads where id = $1 and organization_id = $2 and deleted_at is null`, [ctx.body.leadId, ctx.org.id])).rows[0]);
        if (!visible) throw fail(404, 'LEAD_NOT_FOUND');
      }
      const appt = await service(ctx, async (tx) => {
        const id = await bookAppointment(tx, ctx.org.id, { ...ctx.body, startsAt: new Date(ctx.body.startsAt), source: 'manual', createdBy: ctx.userId });
        return toAppointment((await tx.query<Row>(`${APPOINTMENT_SELECT} where a.id = $1`, [id])).rows[0]!);
      });
      return { status: 201, data: appt };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/appointments/:appointmentId/reschedule`,
    summary: 'Reschedule: reserves the new slot first, then cancels the old one (history kept)',
    tag: 'Appointments',
    permission: 'appointments.manage',
    requireActiveOrg: true,
    body: rescheduleAppointmentSchema,
    responses: { 200: 'AppointmentDTO (the new one)', 409: 'SLOT_UNAVAILABLE' },
    handler: async (ctx) => {
      await ctx.asUser(async (tx) => {
        if (!(await tx.query(`select 1 from public.appointments where id = $1 and organization_id = $2`, [ctx.params.appointmentId, ctx.org.id])).rows[0]) throw fail(404, 'APPOINTMENT_NOT_FOUND');
      });
      return {
        data: await service(ctx, async (tx) => {
          const old = (await tx.query<Row>(`select * from public.appointments where id = $1 and organization_id = $2 for update`, [ctx.params.appointmentId, ctx.org.id])).rows[0];
          if (!old || old.status !== 'confirmed') throw fail(409, 'APPOINTMENT_NOT_ACTIVE');
          const duration = ctx.body.durationMinutes ?? Math.round((new Date(old.ends_at).getTime() - new Date(old.starts_at).getTime()) / 60_000);
          const id = await bookAppointment(tx, ctx.org.id, { calendarId: old.calendar_id, leadId: old.lead_id, title: old.title, notes: old.notes, startsAt: new Date(ctx.body.startsAt), durationMinutes: duration, source: old.source, createdBy: ctx.userId, rescheduledFrom: old.id, ignoreId: old.id });
          await tx.query(`update public.appointments set status = 'canceled', cancel_reason = 'Rescheduled' where id = $1`, [old.id]);
          return toAppointment((await tx.query<Row>(`${APPOINTMENT_SELECT} where a.id = $1`, [id])).rows[0]!);
        }),
      };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/appointments/:appointmentId/cancel`,
    summary: 'Cancel an appointment (frees the slot)',
    tag: 'Appointments',
    permission: 'appointments.manage',
    body: cancelAppointmentSchema,
    responses: { 200: 'AppointmentDTO' },
    handler: async (ctx) => {
      const appt = await service(ctx, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(`update public.appointments set status = 'canceled', cancel_reason = $3 where id = $1 and organization_id = $2 and status = 'confirmed' returning id`, [ctx.params.appointmentId, ctx.org.id, ctx.body.reason ?? null]);
        if (!rows[0]) throw fail(404, 'APPOINTMENT_NOT_FOUND');
        return toAppointment((await tx.query<Row>(`${APPOINTMENT_SELECT} where a.id = $1`, [rows[0].id])).rows[0]!);
      });
      return { data: appt };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/appointments/:appointmentId/status`,
    summary: 'Mark an appointment completed or no-show',
    tag: 'Appointments',
    permission: 'appointments.manage',
    body: appointmentStatusSchema,
    responses: { 200: 'AppointmentDTO' },
    handler: async (ctx) => {
      const appt = await service(ctx, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(`update public.appointments set status = $3 where id = $1 and organization_id = $2 and status = 'confirmed' returning id`, [ctx.params.appointmentId, ctx.org.id, ctx.body.status]);
        if (!rows[0]) throw fail(404, 'APPOINTMENT_NOT_FOUND');
        return toAppointment((await tx.query<Row>(`${APPOINTMENT_SELECT} where a.id = $1`, [rows[0].id])).rows[0]!);
      });
      return { data: appt };
    },
  }),
];

export const automationRoutes = [...complianceRoutes, ...campaignRoutes, ...workflowRoutes, ...appointmentRoutes];
