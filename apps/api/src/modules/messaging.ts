import { withServiceContext, type Queryable } from '@voxlead/database';
import { MESSAGE_CHANNELS, type LeadFormSubmissionDTO, type MessagingOptionsDTO } from '@voxlead/shared-types';
import { conversationListQuerySchema, messageTemplateSchema, sendMessageSchema } from '@voxlead/validation';
import { z } from 'zod';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';
import { readCredentials } from '../integrations/credentials.js';
import { GRAPH, MESSAGING_PROVIDERS } from '../integrations/providers.js';
import { CONVERSATION_SELECT, sendMessage, toConversation, toMessage, toTemplate } from '../messaging/service.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const O = '/organizations/:orgId';
const service = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) =>
  withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });

/** Counts {{1}}, {{2}}… placeholders in a WhatsApp template body. */
const paramCount = (body: string) => Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));

const SIMULATED_TEMPLATES = [
  { name: 'welcome_message', language: 'en', category: 'MARKETING', body: 'Hi {{1}}, thanks for your interest! Reply here if you have any questions.' },
  { name: 'appointment_reminder', language: 'en', category: 'UTILITY', body: 'Hi {{1}}, a reminder of your appointment on {{2}}.' },
];

export const messagingRoutes = [
  defineRoute({
    method: 'get',
    path: `${O}/messages/options`,
    summary: 'Connected accounts that can send WhatsApp, SMS and email (no credentials)',
    tag: 'Messaging',
    permission: 'messages.send',
    responses: { 200: 'MessagingOptionsDTO' },
    handler: async (ctx) => {
      const rows = await service(ctx, async (tx) =>
        (
          await tx.query<Row>(
            `select a.id, a.display_name, a.provider, a.environment,
                    coalesce((select json_agg(json_build_object('id', n.id, 'e164', n.e164) order by n.e164) from public.phone_numbers n
                               where n.provider_account_id = a.id and n.status = 'active' and n.sms_enabled), '[]'::json) as numbers
               from public.provider_accounts a
              where a.organization_id = $1 and a.status = 'connected' and a.provider = any ($2::text[]) order by a.display_name`,
            [ctx.org.id, [...new Set(Object.values(MESSAGING_PROVIDERS).flat())]],
          )
        ).rows,
      );
      const data: MessagingOptionsDTO = { whatsapp: [], sms: [], email: [] };
      for (const r of rows) {
        for (const ch of MESSAGE_CHANNELS) {
          if (!MESSAGING_PROVIDERS[ch].includes(r.provider)) continue;
          if (ch === 'sms' && !r.numbers.length) continue;
          data[ch].push({ accountId: r.id, accountName: r.display_name, provider: r.provider, environment: r.environment, numbers: ch === 'sms' ? r.numbers : [] });
        }
      }
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/conversations`,
    summary: 'WhatsApp, SMS and email conversations (most recent first)',
    tag: 'Messaging',
    permission: 'messages.read',
    query: conversationListQuerySchema,
    responses: { 200: 'ConversationDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(
          `${CONVERSATION_SELECT} where cv.organization_id = $1 and ($2::text is null or cv.channel = $2) and ($3::uuid is null or cv.lead_id = $3)
            order by cv.last_message_at desc nulls last limit 200`,
          [org.id, query.channel ?? null, query.leadId ?? null],
        ),
      );
      return { data: rows.map(toConversation) };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/conversations/:conversationId/messages`,
    summary: 'Messages in a conversation (marks it read)',
    tag: 'Messaging',
    permission: 'messages.read',
    responses: { 200: '{ conversation: ConversationDTO, messages: MessageDTO[] }' },
    handler: async (ctx) => {
      const data = await ctx.asUser(async (tx) => {
        const conv = (await tx.query<Row>(`${CONVERSATION_SELECT} where cv.organization_id = $1 and cv.id = $2`, [ctx.org.id, ctx.params.conversationId])).rows[0];
        if (!conv) throw fail(404, 'CONVERSATION_NOT_FOUND');
        const msgs = await tx.query<Row>(`select * from public.messages where conversation_id = $1 order by created_at limit 500`, [conv.id]);
        return { conversation: toConversation(conv), messages: msgs.rows.map(toMessage) };
      });
      if (data.conversation.unreadCount) await service(ctx, (tx) => tx.query(`update public.conversations set unread_count = 0 where id = $1`, [data.conversation.id]));
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/messages`,
    summary: 'Send a WhatsApp, SMS or email message (consent and every other check runs first)',
    tag: 'Messaging',
    permission: 'messages.send',
    requireActiveOrg: true,
    body: sendMessageSchema,
    responses: { 201: 'SendMessageResultDTO', 422: 'Blocked by a compliance check' },
    handler: async (ctx) => {
      // The lead / conversation must be visible to the sender (RLS).
      const visible = await ctx.asUser(async (tx) =>
        ctx.body.conversationId
          ? (await tx.query(`select 1 from public.conversations where id = $1 and organization_id = $2`, [ctx.body.conversationId, ctx.org.id])).rows[0]
          : (await tx.query(`select 1 from public.leads where id = $1 and organization_id = $2 and deleted_at is null`, [ctx.body.leadId, ctx.org.id])).rows[0],
      );
      if (!visible) throw fail(404, ctx.body.conversationId ? 'CONVERSATION_NOT_FOUND' : 'LEAD_NOT_FOUND');
      const r = await sendMessage(ctx.deps, { ...ctx.body, orgId: ctx.org.id, actorUserId: ctx.userId, mode: 'manual', requestId: ctx.req.requestId });
      if (r.blocked) throw fail(422, 'MESSAGE_BLOCKED', { reasons: r.check.reasons, checks: r.check.checks });
      return { status: 201, data: { message: r.message, conversationId: r.conversationId } };
    },
  }),

  // ------------------------------------------------------------ templates
  defineRoute({
    method: 'get',
    path: `${O}/message-templates`,
    summary: 'Message templates (local, and WhatsApp templates synced from your account)',
    tag: 'Messaging',
    permission: 'messages.read',
    query: z.object({ channel: z.enum(['whatsapp', 'sms', 'email']).optional() }),
    responses: { 200: 'MessageTemplateDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(`select * from public.message_templates where organization_id = $1 and status = 'active' and ($2::text is null or channel = $2) order by channel, name`, [org.id, query.channel ?? null]),
      );
      return { data: rows.map(toTemplate) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/message-templates`,
    summary: 'Create an SMS or email template (WhatsApp templates are synced from your WhatsApp account)',
    tag: 'Messaging',
    permission: 'messages.send',
    requireActiveOrg: true,
    body: messageTemplateSchema,
    responses: { 201: 'MessageTemplateDTO', 409: 'Name taken' },
    handler: async (ctx) => {
      if (ctx.body.channel === 'whatsapp') throw fail(422, 'WHATSAPP_TEMPLATES_ARE_SYNCED');
      if (ctx.body.channel === 'email' && !ctx.body.subject) throw fail(422, 'EMAIL_SUBJECT_REQUIRED');
      const r = await service(ctx, async (tx) =>
        (
          await tx.query<Row>(
            `insert into public.message_templates (organization_id, channel, name, subject, body, created_by) values ($1, $2, $3, $4, $5, $6) returning *`,
            [ctx.org.id, ctx.body.channel, ctx.body.name, ctx.body.subject ?? null, ctx.body.body, ctx.userId],
          )
        ).rows[0],
      );
      return { status: 201, data: toTemplate(r!) };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${O}/message-templates/:templateId`,
    summary: 'Set how WhatsApp template parameters are filled, or edit a local template',
    tag: 'Messaging',
    permission: 'messages.send',
    requireActiveOrg: true,
    body: z.object({ variables: z.array(z.string().max(200)).max(20).optional(), body: z.string().trim().min(1).max(5000).optional(), subject: z.string().trim().max(300).optional() }),
    responses: { 200: 'MessageTemplateDTO' },
    handler: async (ctx) => {
      const r = await service(ctx, async (tx) => {
        const t = (await tx.query<Row>(`select * from public.message_templates where id = $1 and organization_id = $2 and status = 'active'`, [ctx.params.templateId, ctx.org.id])).rows[0];
        if (!t) throw fail(404, 'TEMPLATE_NOT_FOUND');
        // Synced WhatsApp templates: only the parameter mapping is editable (the text is approved by Meta).
        if (t.origin === 'synced' && (ctx.body.body || ctx.body.subject)) throw fail(422, 'WHATSAPP_TEMPLATES_ARE_SYNCED');
        if (ctx.body.variables && t.channel === 'whatsapp' && ctx.body.variables.length !== paramCount(t.body)) throw fail(422, 'TEMPLATE_VARIABLES_MISMATCH', { expected: paramCount(t.body) });
        return (
          await tx.query<Row>(`update public.message_templates set variables = coalesce($2, variables), body = coalesce($3, body), subject = coalesce($4, subject) where id = $1 returning *`, [
            t.id,
            ctx.body.variables ?? null,
            ctx.body.body ?? null,
            ctx.body.subject ?? null,
          ])
        ).rows[0];
      });
      return { data: toTemplate(r!) };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${O}/message-templates/:templateId`,
    summary: 'Archive a template',
    tag: 'Messaging',
    permission: 'messages.send',
    responses: { 204: 'Archived' },
    handler: async (ctx) => {
      const { rows } = await service(ctx, (tx) => tx.query(`update public.message_templates set status = 'archived' where id = $1 and organization_id = $2 and status = 'active' returning id`, [ctx.params.templateId, ctx.org.id]));
      if (!rows[0]) throw fail(404, 'TEMPLATE_NOT_FOUND');
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/integrations/:accountId/sync-templates`,
    summary: 'Copy APPROVED templates from your WhatsApp Business Account',
    tag: 'Messaging',
    permission: 'integrations.manage',
    requireActiveOrg: true,
    sensitive: true,
    responses: { 200: '{ synced: number }' },
    handler: async (ctx) => {
      const { acc, creds } = await service(ctx, async (tx) => {
        const acc = (await tx.query<Row>(`select * from public.provider_accounts where id = $1 and organization_id = $2 and status = 'connected'`, [ctx.params.accountId, ctx.org.id])).rows[0];
        if (!acc || !(acc.provider === 'whatsapp_cloud' || acc.provider === 'mock')) throw fail(404, 'INTEGRATION_NOT_FOUND');
        return { acc, creds: acc.provider === 'mock' ? {} : await readCredentials(tx, ctx.deps.config.credentialsKeyring, ctx.org.id, acc.id) };
      });
      let templates: Array<{ name: string; language: string; category: string | null; body: string }>;
      if (acc.provider === 'mock') templates = SIMULATED_TEMPLATES;
      else {
        const res = await (ctx.deps.providerFetch ?? fetch)(
          `${GRAPH}/${encodeURIComponent(acc.config.businessAccountId)}/message_templates?fields=name,language,status,category,components&limit=100`,
          { headers: { Authorization: `Bearer ${creds.accessToken}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) },
        ).catch(() => null);
        const json = res ? ((await res.json().catch(() => ({}))) as Row) : {};
        if (!res || res.status !== 200) throw fail(502, 'PROVIDER_REQUEST_FAILED', { message: String(json.error?.message ?? 'WhatsApp could not be reached').slice(0, 200) });
        templates = ((json.data ?? []) as Row[])
          .filter((t) => t.status === 'APPROVED')
          .map((t) => ({ name: String(t.name), language: String(t.language), category: t.category ?? null, body: String((t.components ?? []).find((c: Row) => c.type === 'BODY')?.text ?? '') }))
          .filter((t) => t.body);
      }
      const synced = await service(ctx, async (tx) => {
        for (const t of templates) {
          const n = paramCount(t.body);
          const existing = (await tx.query<Row>(`select id, variables from public.message_templates where organization_id = $1 and channel = 'whatsapp' and name = $2 and coalesce(language, '') = $3 and status = 'active'`, [ctx.org.id, t.name, t.language])).rows[0];
          if (existing) {
            const vars = (existing.variables as string[]).length === n ? existing.variables : Array.from({ length: n }, (_, i) => (i === 0 ? '{{first_name}}' : ''));
            await tx.query(`update public.message_templates set body = $2, category = $3, variables = $4, origin = 'synced', provider_account_id = $5 where id = $1`, [existing.id, t.body, t.category, vars, acc.id]);
          } else {
            await tx.query(
              `insert into public.message_templates (organization_id, channel, name, language, category, body, variables, origin, provider_account_id, created_by) values ($1, 'whatsapp', $2, $3, $4, $5, $6, 'synced', $7, $8)`,
              [ctx.org.id, t.name, t.language, t.category, t.body, Array.from({ length: n }, (_, i) => (i === 0 ? '{{first_name}}' : '')), acc.id, ctx.userId],
            );
          }
        }
        return templates.length;
      });
      return { data: { synced } };
    },
  }),

  // ------------------------------------------------------------ lead forms
  defineRoute({
    method: 'get',
    path: `${O}/integrations/:accountId/lead-submissions`,
    summary: 'Recent lead form submissions received by this account',
    tag: 'Integrations',
    permission: 'integrations.read',
    responses: { 200: 'LeadFormSubmissionDTO[]' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) => tx.query<Row>(`select * from public.lead_form_submissions where organization_id = $1 and provider_account_id = $2 order by received_at desc limit 50`, [org.id, params.accountId]));
      return {
        data: rows.map((r): LeadFormSubmissionDTO => ({ id: r.id, provider: r.provider, externalId: r.external_id, formId: r.form_id, isTest: r.is_test, status: r.status, leadId: r.lead_id, error: r.error, receivedAt: iso(r.received_at)! })),
      };
    },
  }),
];
