import type { Queryable } from '@voxlead/database';
import { contactDisplayName, type CallDTO, type CallPageDTO, type CallSummaryDTO } from '@voxlead/shared-types';
import { callListQuerySchema, setInboundAgentSchema, simulateEndSchema, simulateSpeechSchema, startCallSchema } from '@voxlead/validation';
import { isProduction } from '../config.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';
import type { VoiceService } from '../voice/service.js';
import { CALLING_PROVIDERS } from '../automation/guard.js';

type Row = Record<string, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const B = '/organizations/:orgId/calls';

function voice(ctx: HandlerContext<unknown, unknown>): VoiceService {
  if (!ctx.deps.voice) throw new Error('Voice service not initialized');
  return ctx.deps.voice;
}
const meta = (ctx: HandlerContext<unknown, unknown>) => ({ requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') });

const CALL_SELECT = `
  select c.*, ag.name as agent_name, v.version as agent_version,
         ct.first_name, ct.last_name, ct.email as contact_email, ct.phone as contact_phone, ct.company,
         p.full_name as initiator_name, p.email as initiator_email
    from public.calls c
    left join public.agents ag on ag.id = c.agent_id
    left join public.agent_versions v on v.id = c.agent_version_id
    left join public.contacts ct on ct.id = c.contact_id
    left join public.profiles p on p.id = c.initiated_by`;

function toSummary(r: Row): CallSummaryDTO {
  return {
    id: r.id,
    direction: r.direction,
    status: r.status,
    disposition: r.disposition,
    environment: r.environment,
    provider: r.provider,
    lead: r.lead_id ? { id: r.lead_id, name: contactDisplayName({ firstName: r.first_name, lastName: r.last_name, email: r.contact_email, phone: r.contact_phone, company: r.company }) } : null,
    agent: r.agent_id ? { id: r.agent_id, name: r.agent_name } : null,
    fromNumber: r.from_number,
    toNumber: r.to_number,
    durationSeconds: r.duration_seconds,
    summary: r.summary,
    createdAt: iso(r.created_at)!,
    endedAt: iso(r.ended_at),
  };
}

async function getCall(tx: Queryable, orgId: string, id: string): Promise<CallDTO> {
  const { rows } = await tx.query<Row>(`${CALL_SELECT} where c.organization_id = $1 and c.id = $2`, [orgId, id]);
  const r = rows[0];
  if (!r) throw fail(404, 'CALL_NOT_FOUND');
  const events = await tx.query<Row>(`select id, source, event_type, status, created_at from public.call_events where call_id = $1 order by created_at`, [id]);
  return {
    ...toSummary(r),
    agentVersion: r.agent_version ?? null,
    providerAccountId: r.provider_account_id,
    providerCallId: r.provider_call_id,
    accountOwnershipMode: 'customer_owned',
    consentReference: r.consent_reference,
    transcript: r.transcript ?? [],
    extraction: r.extraction,
    recordingRef: r.recording_ref,
    failureReason: r.failure_reason,
    startedAt: iso(r.started_at),
    answeredAt: iso(r.answered_at),
    initiatedBy: r.initiated_by ? { id: r.initiated_by, name: r.initiator_name, email: r.initiator_email } : null,
    events: events.rows.map((e) => ({ id: e.id, source: e.source, eventType: e.event_type, status: e.status, createdAt: iso(e.created_at)! })),
  };
}

/** Loads a simulator call the user can see (RLS), checking it is still running. */
async function visibleMockCall(ctx: HandlerContext<unknown, unknown>, id: string) {
  if (isProduction(ctx.deps.config)) throw fail(403, 'SIMULATOR_NOT_ALLOWED_IN_PRODUCTION');
  const call = await ctx.asUser((tx) => getCall(tx, ctx.org.id, id));
  if (call.provider !== 'mock') throw fail(409, 'SIMULATOR_ONLY');
  return call;
}

export const callRoutes = [
  defineRoute({
    method: 'get',
    path: `${B}/options`,
    summary: 'Published agents and connected calling lines you can use (no credentials)',
    tag: 'Calls',
    permission: 'calls.make',
    responses: { 200: '{ agents, lines }' },
    handler: async (ctx) => {
      const data = await voice(ctx).tx(meta(ctx), ctx.userId, async (tx) => {
        const agents = await tx.query<Row>(
          `select a.id, a.name, v.version, v.config->>'language' as language from public.agents a join public.agent_versions v on v.id = a.current_version_id
            where a.organization_id = $1 and a.status = 'published' order by a.name`,
          [ctx.org.id],
        );
        const lines = await tx.query<Row>(
          `select a.id, a.display_name, a.provider, a.environment, n.id as number_id, n.e164, n.friendly_name
             from public.provider_accounts a join public.phone_numbers n on n.provider_account_id = a.id and n.status = 'active' and n.voice_enabled
            where a.organization_id = $1 and a.status = 'connected' and a.provider = any ($2::text[])
            order by a.display_name, n.e164`,
          [ctx.org.id, CALLING_PROVIDERS],
        );
        return {
          agents: agents.rows.map((a) => ({ id: a.id, name: a.name, version: a.version, language: a.language ?? 'en-IN' })),
          lines: lines.rows.map((l) => ({ accountId: l.id, accountName: l.display_name, provider: l.provider, environment: l.environment, numberId: l.number_id, e164: l.e164, friendlyName: l.friendly_name })),
        };
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: B,
    summary: 'Start an AI call to a lead (only ever on an explicit request; consent must be confirmed)',
    tag: 'Calls',
    permission: 'calls.make',
    requireActiveOrg: true,
    billing: { feature: 'ai_agent_basic' },
    sensitive: true,
    body: startCallSchema,
    responses: { 201: 'CallDTO', 409: 'Do not contact / integration not connected / agent not published', 422: 'Unsupported language or number', 429: 'Too many active calls', 503: 'PUBLIC_API_URL required' },
    handler: async (ctx) => {
      const { org, body } = ctx;
      // Load under the caller's RLS: they must be able to see the lead and the agent.
      const { lead, agent } = await ctx.asUser(async (tx) => {
        const lead = (
          await tx.query<Row>(
            `select l.id, l.contact_id, c.phone, c.do_not_contact from public.leads l join public.contacts c on c.id = l.contact_id
              where l.organization_id = $1 and l.id = $2 and l.deleted_at is null`,
            [org.id, body.leadId],
          )
        ).rows[0];
        if (!lead) throw fail(404, 'LEAD_NOT_FOUND');
        const agent = (
          await tx.query<Row>(
            `select a.id, a.current_version_id as version_id, v.config from public.agents a join public.agent_versions v on v.id = a.current_version_id
              where a.organization_id = $1 and a.id = $2 and a.status = 'published'`,
            [org.id, body.agentId],
          )
        ).rows[0];
        if (!agent) throw fail(409, 'AGENT_NOT_PUBLISHED');
        return { lead, agent };
      });
      const callId = await voice(ctx).startCall({ orgId: org.id, userId: ctx.userId, meta: meta(ctx) }, body, lead as never, agent as never);
      return { status: 201, data: await ctx.asUser((tx) => getCall(tx, org.id, callId)) };
    },
  }),
  defineRoute({
    method: 'get',
    path: B,
    summary: 'Calls (for leads you can see)',
    tag: 'Calls',
    permission: 'calls.read',
    query: callListQuerySchema,
    responses: { 200: 'CallPageDTO' },
    handler: async ({ asUser, org, query }) => {
      const params: unknown[] = [org.id];
      const conds = ['c.organization_id = $1'];
      const add = (sql: string, v: unknown) => (params.push(v), conds.push(sql.replace('?', `$${params.length}`)));
      if (query.leadId) add('c.lead_id = ?', query.leadId);
      if (query.agentId) add('c.agent_id = ?', query.agentId);
      if (query.status === 'active') conds.push(`c.status in ('queued','initiated','ringing','in_progress')`);
      else if (query.status === 'ended') conds.push(`c.status in ('completed','busy','no_answer','failed','canceled')`);
      else if (query.status) add('c.status = ?', query.status);
      if (query.hasTranscript === 'true') conds.push(`jsonb_array_length(c.transcript) > 1`);
      const data = await asUser(async (tx) => {
        const total = Number((await tx.query<{ n: string }>(`select count(*) n from public.calls c where ${conds.join(' and ')}`, params)).rows[0]?.n ?? 0);
        const { rows } = await tx.query<Row>(`${CALL_SELECT} where ${conds.join(' and ')} order by c.created_at desc limit ${query.pageSize} offset ${(query.page - 1) * query.pageSize}`, params);
        return { items: rows.map(toSummary), total, page: query.page, pageSize: query.pageSize } satisfies CallPageDTO;
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/:callId`,
    summary: 'Call with transcript, extraction and status history',
    tag: 'Calls',
    permission: 'calls.read',
    responses: { 200: 'CallDTO', 404: 'Not found or not visible' },
    handler: async ({ asUser, org, params }) => ({ data: await asUser((tx) => getCall(tx, org.id, params.callId!)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:callId/simulate`,
    summary: 'SIMULATOR ONLY — say something as the person being called',
    tag: 'Calls (simulator)',
    permission: 'calls.make',
    body: simulateSpeechSchema,
    responses: { 200: 'CallDTO', 409: 'Not a simulator call / ended' },
    handler: async (ctx) => {
      const call = await visibleMockCall(ctx, ctx.params.callId!);
      if (call.status !== 'in_progress') throw fail(409, 'CALL_NOT_ACTIVE');
      await voice(ctx).tx(meta(ctx), ctx.userId, async (tx) => {
        const turn = await voice(ctx).takeTurn(tx, call.id, ctx.body.text);
        if (turn.ended) await voice(ctx).applyStatus(tx, call.id, 'completed', { source: 'simulator' });
      });
      return { data: await ctx.asUser((tx) => getCall(tx, ctx.org.id, call.id)) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:callId/simulate/end`,
    summary: 'SIMULATOR ONLY — end the call with an outcome (completed, no answer, busy, failed)',
    tag: 'Calls (simulator)',
    permission: 'calls.make',
    body: simulateEndSchema,
    responses: { 200: 'CallDTO' },
    handler: async (ctx) => {
      const call = await visibleMockCall(ctx, ctx.params.callId!);
      await voice(ctx).tx(meta(ctx), ctx.userId, (tx) => voice(ctx).applyStatus(tx, call.id, ctx.body.outcome, { source: 'simulator' }));
      return { data: await ctx.asUser((tx) => getCall(tx, ctx.org.id, call.id)) };
    },
  }),
  defineRoute({
    method: 'patch',
    path: '/organizations/:orgId/integrations/:accountId/numbers/:numberId',
    summary: 'Choose which published agent answers inbound calls to this number (or none)',
    tag: 'Integrations',
    permission: 'integrations.manage',
    requireActiveOrg: true,
    body: setInboundAgentSchema,
    responses: { 200: '{ inboundAgentId, inboundWebhookUrl }', 409: 'Agent not published' },
    handler: async (ctx) => {
      const data = await voice(ctx).tx(meta(ctx), ctx.userId, async (tx) => {
        if (ctx.body.inboundAgentId) {
          const ok = (await tx.query(`select 1 from public.agents where id = $1 and organization_id = $2 and status = 'published'`, [ctx.body.inboundAgentId, ctx.org.id])).rows[0];
          if (!ok) throw fail(409, 'AGENT_NOT_PUBLISHED');
        }
        const { rows } = await tx.query<{ id: string }>(
          `update public.phone_numbers set inbound_agent_id = $4 where id = $1 and provider_account_id = $2 and organization_id = $3 and status = 'active' returning id`,
          [ctx.params.numberId, ctx.params.accountId, ctx.org.id, ctx.body.inboundAgentId],
        );
        if (!rows[0]) throw fail(404, 'NOT_FOUND');
        const base = ctx.deps.config.voice.publicApiUrl;
        return {
          inboundAgentId: ctx.body.inboundAgentId,
          inboundWebhookUrl: base ? `${base}/api/v1/webhooks/voice/twilio/numbers/${rows[0].id}/voice` : null,
          statusCallbackUrl: base ? `${base}/api/v1/webhooks/voice/twilio/status` : null,
        };
      });
      return { data };
    },
  }),
];
