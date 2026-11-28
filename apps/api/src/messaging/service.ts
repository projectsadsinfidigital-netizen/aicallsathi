/**
 * Messaging: send (WhatsApp, SMS, email) through the customer's own provider
 * accounts, record inbound messages and delivery receipts, and honour opt-outs.
 *
 * Sending happens in three steps so no transaction is held open while a
 * provider is called: (1) resolve the thread and run the compliance guard,
 * then queue the message; (2) call the provider; (3) store the outcome.
 * A blocked attempt is logged to compliance_events and nothing is sent.
 */
import { createHash, randomBytes } from 'node:crypto';
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { ComplianceCheckDTO, ConversationDTO, MessageChannel, MessageDTO, MessageStatus, MessageTemplateDTO } from '@voxlead/shared-types';
import { checkMessageCommunication, WHATSAPP_WINDOW_MS } from '../automation/guard.js';
import { HttpError, messageFor } from '../http/errors.js';
import { readCredentials } from '../integrations/credentials.js';
import { getProvider } from '../integrations/providers.js';
import type { AppDeps } from '../types.js';
import { sendSendgridEmail, sendTwilioSms, sendWhatsApp, type SendResult } from './senders.js';

type Row = Record<string, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

/** Opt-out keywords (whole message, case-insensitive). */
export const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT', 'OPT OUT'];

// ---------------------------------------------------------------- mappers
export function toMessage(r: Row): MessageDTO {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    direction: r.direction,
    channel: r.channel,
    status: r.status,
    body: r.body,
    subject: r.subject,
    templateName: r.template_name,
    error: r.error,
    sentBy: r.sent_by,
    createdAt: iso(r.created_at)!,
    sentAt: iso(r.sent_at),
    deliveredAt: iso(r.delivered_at),
    readAt: iso(r.read_at),
  };
}

export function toTemplate(r: Row): MessageTemplateDTO {
  return { id: r.id, channel: r.channel, name: r.name, language: r.language, category: r.category, subject: r.subject, body: r.body, variables: r.variables ?? [], origin: r.origin, providerAccountId: r.provider_account_id, createdAt: iso(r.created_at)! };
}

export const CONVERSATION_SELECT = `
  select cv.*, a.provider, a.environment,
         nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), '') as contact_name,
         lm.body as last_body, lm.direction as last_direction, lm.status as last_status
    from public.conversations cv
    join public.provider_accounts a on a.id = cv.provider_account_id
    join public.contacts ct on ct.id = cv.contact_id
    left join lateral (select body, direction, status from public.messages m where m.conversation_id = cv.id order by m.created_at desc limit 1) lm on true`;

export function toConversation(r: Row): ConversationDTO {
  const lastIn = r.last_inbound_at ? new Date(r.last_inbound_at) : null;
  return {
    id: r.id,
    channel: r.channel,
    providerAccountId: r.provider_account_id,
    providerName: getProvider(r.provider)?.name ?? r.provider,
    environment: r.environment,
    address: r.address,
    contact: { id: r.contact_id, name: r.contact_name ?? r.address },
    leadId: r.lead_id,
    lastMessageAt: iso(r.last_message_at),
    lastInboundAt: iso(r.last_inbound_at),
    replyWindowEndsAt: r.channel === 'whatsapp' && lastIn ? new Date(lastIn.getTime() + WHATSAPP_WINDOW_MS).toISOString() : null,
    unreadCount: r.unread_count,
    lastMessage: r.last_direction ? { body: r.last_body, direction: r.last_direction, status: r.last_status } : null,
  };
}

/** Replaces {{first_name}}, {{last_name}}, {{name}}, {{company}} (unknown placeholders are left as is). */
export function renderText(text: string, c: { first_name?: string | null; last_name?: string | null; company?: string | null }): string {
  const values: Record<string, string> = {
    first_name: c.first_name ?? '',
    last_name: c.last_name ?? '',
    name: [c.first_name, c.last_name].filter(Boolean).join(' '),
    company: c.company ?? '',
  };
  return text.replace(/\{\{\s*(first_name|last_name|name|company)\s*\}\}/g, (_m, k: string) => values[k] ?? '');
}

// ---------------------------------------------------------------- threads
async function upsertConversation(tx: Queryable, v: { orgId: string; channel: MessageChannel; accountId: string; contactId: string; leadId: string | null; address: string }): Promise<Row> {
  const { rows } = await tx.query<Row>(
    `insert into public.conversations (organization_id, channel, provider_account_id, contact_id, lead_id, address)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (provider_account_id, channel, lower(address))
     do update set lead_id = coalesce(public.conversations.lead_id, excluded.lead_id)
     returning *`,
    [v.orgId, v.channel, v.accountId, v.contactId, v.leadId, v.address],
  );
  return rows[0]!;
}

// ---------------------------------------------------------------- send
export interface SendInput {
  orgId: string;
  actorUserId: string | null;
  channel: MessageChannel;
  providerAccountId: string;
  leadId?: string;
  conversationId?: string;
  fromNumberId?: string;
  text?: string;
  subject?: string;
  templateId?: string;
  mode: 'manual' | 'workflow';
  workflowExecutionId?: string;
  requestId: string;
}

export type SendOutcome = { blocked: true; check: ComplianceCheckDTO } | { blocked: false; message: MessageDTO; conversationId: string; retryable: boolean };

interface Prepared {
  messageId: string;
  conversationId: string;
  provider: string;
  config: Record<string, string>;
  creds: Record<string, string>;
  to: string;
  from: string;
  text: string;
  subject: string | null;
  template: { name: string; language: string; params: string[] } | null;
  unsubscribeUrl: string | null;
}

export async function sendMessage(deps: AppDeps, input: SendInput): Promise<SendOutcome> {
  const meta = { requestId: input.requestId };
  const prep = await withServiceContext(
    deps.db,
    meta,
    async (tx): Promise<Prepared | { blocked: true; check: ComplianceCheckDTO }> => {
      const acc = (await tx.query<Row>(`select * from public.provider_accounts where id = $1 and organization_id = $2`, [input.providerAccountId, input.orgId])).rows[0];
      if (!acc) throw fail(404, 'INTEGRATION_NOT_FOUND');

      // Resolve the thread (existing conversation, or the lead's contact on this channel).
      let conv: Row;
      let contact: Row;
      if (input.conversationId) {
        conv = (await tx.query<Row>(`select * from public.conversations where id = $1 and organization_id = $2`, [input.conversationId, input.orgId])).rows[0]!;
        if (!conv) throw fail(404, 'CONVERSATION_NOT_FOUND');
        if (conv.channel !== input.channel || conv.provider_account_id !== acc.id) throw fail(422, 'CONVERSATION_MISMATCH');
        contact = (await tx.query<Row>(`select * from public.contacts where id = $1`, [conv.contact_id])).rows[0]!;
      } else {
        const lead = (await tx.query<Row>(`select id, contact_id from public.leads where id = $1 and organization_id = $2 and deleted_at is null`, [input.leadId, input.orgId])).rows[0];
        if (!lead) throw fail(404, 'LEAD_NOT_FOUND');
        contact = (await tx.query<Row>(`select * from public.contacts where id = $1`, [lead.contact_id])).rows[0]!;
        const address = input.channel === 'email' ? contact.email?.toLowerCase() : contact.phone;
        if (!address) throw fail(422, input.channel === 'email' ? 'CONTACT_HAS_NO_EMAIL' : 'CONTACT_HAS_NO_PHONE');
        conv = await upsertConversation(tx, { orgId: input.orgId, channel: input.channel, accountId: acc.id, contactId: contact.id, leadId: lead.id, address });
      }

      // Content: a template (rendered for this contact) or free text.
      let text = input.text ? renderText(input.text, contact) : '';
      let subject = input.subject ? renderText(input.subject, contact) : null;
      let template: Prepared['template'] = null;
      let templateRow: Row | undefined;
      if (input.templateId) {
        templateRow = (await tx.query<Row>(`select * from public.message_templates where id = $1 and organization_id = $2 and status = 'active'`, [input.templateId, input.orgId])).rows[0];
        if (!templateRow || templateRow.channel !== input.channel) throw fail(404, 'TEMPLATE_NOT_FOUND');
        if (input.channel === 'whatsapp') {
          const params = (templateRow.variables as string[]).map((v) => renderText(v, contact).trim() || '-');
          template = { name: templateRow.name, language: templateRow.language ?? 'en', params };
          text = String(templateRow.body).replace(/\{\{(\d+)\}\}/g, (_m, n: string) => params[Number(n) - 1] ?? '');
        } else {
          text = renderText(templateRow.body, contact);
          subject = templateRow.subject ? renderText(templateRow.subject, contact) : subject;
        }
      }
      if (!text.trim()) throw fail(422, 'MESSAGE_EMPTY');

      const check = await checkMessageCommunication(tx, deps.config, {
        orgId: input.orgId,
        contactId: contact.id,
        channel: input.channel,
        address: conv.address,
        actorUserId: input.actorUserId,
        providerAccountId: acc.id,
        action: input.mode === 'workflow' ? 'workflow_message' : 'manual_message',
        lastInboundAt: conv.last_inbound_at ? new Date(conv.last_inbound_at) : null,
        isTemplate: !!template,
        context: { conversationId: conv.id, templateId: input.templateId ?? null, workflowExecutionId: input.workflowExecutionId ?? null },
      });
      if (!check.allowed) return { blocked: true, check };

      // Sender address.
      const config = (acc.config ?? {}) as Record<string, string>;
      let from: string;
      if (input.channel === 'sms') {
        const num = (
          await tx.query<Row>(
            `select e164 from public.phone_numbers where provider_account_id = $1 and status = 'active' and sms_enabled and ($2::uuid is null or id = $2) order by e164 limit 1`,
            [acc.id, input.fromNumberId ?? null],
          )
        ).rows[0];
        if (!num) throw fail(422, 'INVALID_SMS_NUMBER');
        from = num.e164;
      } else if (input.channel === 'email') {
        from = acc.provider === 'mock' ? 'simulator@voxlead.invalid' : config.fromEmail ?? '';
      } else {
        from = acc.provider === 'mock' ? '+15550100001' : String(acc.provider_details?.displayPhoneNumber ?? config.phoneNumberId ?? '');
      }

      // Email: every message carries a one-click unsubscribe link.
      let unsubscribeHash: string | null = null;
      let unsubscribeUrl: string | null = null;
      const messageId = (await tx.query<{ id: string }>(`select gen_random_uuid() as id`)).rows[0]!.id;
      if (input.channel === 'email') {
        const base = deps.config.voice.publicApiUrl ?? (acc.provider === 'mock' ? 'https://voxlead.invalid' : null);
        if (!base) throw fail(422, 'PUBLIC_API_URL_REQUIRED');
        const token = randomBytes(24).toString('base64url');
        unsubscribeHash = hashToken(token);
        unsubscribeUrl = `${base}/api/v1/public/unsubscribe/${messageId}?token=${token}`;
        text = `${text}\n\n—\nTo stop receiving these emails, unsubscribe: ${unsubscribeUrl}`;
        subject ??= 'A message for you';
      }

      await tx.query(
        `insert into public.messages (id, organization_id, conversation_id, provider_account_id, direction, channel, status, body, subject, template_id, template_name,
                                      from_address, to_address, unsubscribe_hash, sent_by, workflow_execution_id)
         values ($1, $2, $3, $4, 'outbound', $5, 'queued', $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [messageId, input.orgId, conv.id, acc.id, input.channel, text.slice(0, 10000), subject, templateRow?.id ?? null, templateRow?.name ?? null, from, conv.address, unsubscribeHash, input.mode === 'manual' ? input.actorUserId : null, input.workflowExecutionId ?? null],
      );
      await tx.query(`update public.conversations set last_message_at = now(), lead_id = coalesce(lead_id, $2) where id = $1`, [conv.id, input.leadId ?? null]);
      const creds = acc.provider === 'mock' ? {} : await readCredentials(tx, deps.config.credentialsKeyring, input.orgId, acc.id);
      return { messageId, conversationId: conv.id, provider: acc.provider, config, creds, to: conv.address, from, text, subject, template, unsubscribeUrl };
    },
    { actorUserId: input.actorUserId ?? undefined },
  );
  if ('blocked' in prep) return prep;

  // Step 2: the provider call (outside any transaction).
  const result = await deliver(deps, prep);

  // Step 3: store the outcome.
  const row = await withServiceContext(deps.db, meta, async (tx) => {
    if (result.ok) {
      const simulated = prep.provider === 'mock';
      return (
        await tx.query<Row>(
          `update public.messages set status = $2, provider_message_id = $3, sent_at = now(), delivered_at = case when $4 then now() end where id = $1 returning *`,
          [prep.messageId, simulated ? 'delivered' : 'sent', result.providerMessageId ?? (simulated ? `sim-${prep.messageId}` : null), simulated],
        )
      ).rows[0]!;
    }
    return (await tx.query<Row>(`update public.messages set status = 'failed', error = $2 where id = $1 returning *`, [prep.messageId, result.message.slice(0, 500)])).rows[0]!;
  });
  return { blocked: false, message: toMessage(row), conversationId: prep.conversationId, retryable: !result.ok && result.retryable };
}

async function deliver(deps: AppDeps, p: Prepared): Promise<SendResult> {
  const f = deps.providerFetch ?? fetch;
  switch (p.provider) {
    case 'mock':
      return { ok: true, providerMessageId: null };
    case 'whatsapp_cloud':
      return sendWhatsApp(f, { accessToken: p.creds.accessToken ?? '', phoneNumberId: p.config.phoneNumberId ?? '' }, p.template ? { to: p.to, template: p.template } : { to: p.to, text: p.text });
    case 'twilio': {
      const base = deps.config.voice.publicApiUrl;
      return sendTwilioSms(f, { accountSid: p.config.accountSid ?? '', authToken: p.creds.authToken ?? '' }, { to: p.to, from: p.from, body: p.text, statusCallback: base ? `${base}/api/v1/webhooks/sms/twilio/status` : null });
    }
    case 'sendgrid':
      return sendSendgridEmail(f, p.creds.apiKey ?? '', { from: p.from, fromName: p.config.fromName ?? null, to: p.to, subject: p.subject ?? '', text: p.text, unsubscribeUrl: p.unsubscribeUrl!, messageId: p.messageId });
    default:
      return { ok: false, message: 'This provider cannot send messages.', retryable: false };
  }
}

// ---------------------------------------------------------------- inbound
export interface InboundInput {
  orgId: string;
  accountId: string;
  channel: 'whatsapp' | 'sms';
  from: string;
  to: string | null;
  text: string;
  providerMessageId: string;
  profileName?: string | null;
}

/** Stores an inbound message (idempotent by provider message id). Creates the contact and lead if new. */
export async function recordInbound(tx: Queryable, m: InboundInput): Promise<{ messageId: string; duplicate: boolean; optedOut: boolean }> {
  const dup = (await tx.query<{ id: string }>(`select id from public.messages where provider_account_id = $1 and provider_message_id = $2`, [m.accountId, m.providerMessageId])).rows[0];
  if (dup) return { messageId: dup.id, duplicate: true, optedOut: false };

  let contactId = (await tx.query<{ id: string }>(`select id from public.contacts where organization_id = $1 and phone = $2 and deleted_at is null order by created_at limit 1`, [m.orgId, m.from])).rows[0]?.id;
  if (!contactId) {
    const [first, ...rest] = (m.profileName ?? '').trim().split(/\s+/).filter(Boolean);
    contactId = (await tx.query<{ id: string }>(`insert into public.contacts (organization_id, phone, first_name, last_name) values ($1, $2, $3, $4) returning id`, [m.orgId, m.from, first ?? null, rest.join(' ') || null])).rows[0]!.id;
  }
  let leadId = (await tx.query<{ id: string }>(`select id from public.leads where contact_id = $1 and deleted_at is null order by created_at desc limit 1`, [contactId])).rows[0]?.id;
  leadId ??= (
    await tx.query<{ id: string }>(
      `insert into public.leads (organization_id, contact_id, stage_id, source_id, title)
       values ($1, $2, (select id from public.lead_stages where organization_id = $1 and is_default and archived_at is null limit 1),
               (select id from public.lead_sources where organization_id = $1 and key = $3), $4) returning id`,
      [m.orgId, contactId, m.channel === 'whatsapp' ? 'whatsapp' : 'other', m.channel === 'whatsapp' ? 'WhatsApp enquiry' : 'SMS enquiry'],
    )
  ).rows[0]!.id;

  const conv = await upsertConversation(tx, { orgId: m.orgId, channel: m.channel, accountId: m.accountId, contactId, leadId, address: m.from });
  await tx.query(`update public.conversations set last_inbound_at = now(), last_message_at = now(), unread_count = unread_count + 1 where id = $1`, [conv.id]);
  const msg = (
    await tx.query<{ id: string }>(
      `insert into public.messages (organization_id, conversation_id, provider_account_id, direction, channel, status, body, from_address, to_address, provider_message_id)
       values ($1, $2, $3, 'inbound', $4, 'received', $5, $6, $7, $8) returning id`,
      [m.orgId, conv.id, m.accountId, m.channel, m.text.slice(0, 10000), m.from, m.to, m.providerMessageId],
    )
  ).rows[0]!;

  const optedOut = STOP_WORDS.includes(m.text.trim().toUpperCase());
  if (optedOut) await optOut(tx, { orgId: m.orgId, contactId, channel: m.channel, address: m.from, reason: `Replied "${m.text.trim().slice(0, 20)}"` });
  return { messageId: msg.id, duplicate: false, optedOut };
}

/** Withdraws channel consent and suppresses the address (kept as evidence). */
export async function optOut(tx: Queryable, v: { orgId: string; contactId: string | null; channel: MessageChannel; address: string; reason: string }) {
  if (v.contactId) {
    await tx.query(`update public.consent_records set withdrawn_at = now(), withdrawn_reason = $3 where contact_id = $1 and channel = $2 and withdrawn_at is null`, [v.contactId, v.channel, v.reason.slice(0, 500)]);
  }
  await tx.query(
    `insert into public.suppression_list (organization_id, channel, value, reason) values ($1, $2, $3, $4) on conflict (organization_id, channel, lower(value)) do nothing`,
    [v.orgId, v.channel, v.address, v.reason.slice(0, 300)],
  );
  await tx.query(`insert into public.compliance_events (organization_id, contact_id, channel, action, allowed, reasons, context) values ($1, $2, $3, 'opt_out', true, '{}', $4::jsonb)`, [
    v.orgId,
    v.contactId,
    v.channel,
    JSON.stringify({ reason: v.reason }),
  ]);
}

const STATUS_RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };

/** Applies a provider delivery receipt. Status only moves forward; failures are recorded unless already delivered. */
export async function applyMessageStatus(tx: Queryable, accountId: string, providerMessageId: string, status: MessageStatus, error?: string | null): Promise<boolean> {
  const msg = (await tx.query<Row>(`select id, status from public.messages where provider_account_id = $1 and provider_message_id = $2 and direction = 'outbound'`, [accountId, providerMessageId])).rows[0];
  if (!msg) return false;
  if (status === 'failed') {
    if ((STATUS_RANK[msg.status] ?? 0) < 2) await tx.query(`update public.messages set status = 'failed', error = $2 where id = $1`, [msg.id, (error ?? 'Delivery failed').slice(0, 500)]);
    return true;
  }
  if ((STATUS_RANK[status] ?? -1) <= (STATUS_RANK[msg.status] ?? (msg.status === 'failed' ? -1 : 99))) return true;
  await tx.query(
    `update public.messages set status = $2, sent_at = coalesce(sent_at, now()),
            delivered_at = case when $2 in ('delivered','read') then coalesce(delivered_at, now()) else delivered_at end,
            read_at = case when $2 = 'read' then now() else read_at end, error = null
      where id = $1`,
    [msg.id, status],
  );
  return true;
}
