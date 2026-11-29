/**
 * Website integration: mappers, form submissions → CRM leads, and the website
 * chatbot (the Phase 4 rule-based agent engine, using the agent's PUBLISHED config).
 * Website leads are never called or messaged automatically. Consent is recorded
 * only when the visitor ticks the consent box, with the exact wording as evidence.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { buildExtraction, buildKnowledge, replyTo, startConversation, type EngineState } from '@voxlead/agent-engine';
import { mapDatabaseError, type Queryable } from '@voxlead/database';
import type { AgentConfig, FormFieldDef, TranscriptTurn, WebsiteConsentConfig, WebsiteDTO, WebsiteFormDTO } from '@voxlead/shared-types';
import { agentConfigSchema, type UpdateLeadInput } from '@voxlead/validation';
import { createLead, updateLead, withSavepoint } from '../crm/service.js';
import { HttpError, messageFor } from '../http/errors.js';
import { extractionToLeadPatch } from '../modules/agents.js';

type Row = Record<string, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const newSiteKey = () => `vxs_${randomBytes(18).toString('base64url')}`;
export const newVerificationToken = () => randomBytes(18).toString('base64url');

const consentOf = (raw: unknown): WebsiteConsentConfig => {
  const c = (raw ?? {}) as Partial<WebsiteConsentConfig>;
  return { enabled: !!c.enabled, channels: Array.isArray(c.channels) ? c.channels : [], text: c.text ?? '', policyVersion: c.policyVersion ?? null };
};

export function toWebsite(r: Row): WebsiteDTO {
  return {
    id: r.id,
    name: r.name,
    domain: r.domain,
    allowSubdomains: r.allow_subdomains,
    siteKey: r.site_key,
    status: r.status,
    verified: !!r.verified_at,
    verifiedAt: iso(r.verified_at),
    verificationMethod: r.verification_method,
    lastCheckAt: iso(r.last_check_at),
    lastCheckError: r.last_check_error,
    analyticsEnabled: r.analytics_enabled,
    chatbot: { enabled: r.chatbot_enabled, agentId: r.chatbot_agent_id, title: r.chatbot_title, color: r.chatbot_color, consent: consentOf(r.chatbot_consent) },
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

export function toForm(r: Row): WebsiteFormDTO {
  return {
    id: r.id,
    websiteId: r.website_id,
    name: r.name,
    fields: r.fields as FormFieldDef[],
    submitLabel: r.submit_label,
    successMessage: r.success_message,
    consent: consentOf(r.consent),
    status: r.status,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

// ------------------------------------------------------------------ shared helpers
async function websiteSourceId(tx: Queryable, orgId: string): Promise<string> {
  await tx.query(`insert into public.lead_sources (organization_id, key, name) values ($1, 'website', 'Website') on conflict do nothing`, [orgId]);
  return (await tx.query<{ id: string }>(`select id from public.lead_sources where organization_id = $1 and key = 'website'`, [orgId])).rows[0]!.id;
}

/** Records consent for each configured channel, unless the contact already has an active one. */
async function recordConsent(tx: Queryable, orgId: string, contactId: string, consent: WebsiteConsentConfig, where: string) {
  const evidence = `${where}: the visitor ticked "${consent.text}" (${new Date().toISOString()})`.slice(0, 2000);
  for (const channel of consent.channels) {
    await tx.query(
      `insert into public.consent_records (organization_id, contact_id, channel, purpose, source, evidence, policy_version)
       select $1, $2, $3, 'Website enquiry follow-up', 'web_form', $4, $5
        where not exists (select 1 from public.consent_records where contact_id = $2 and channel = $3 and withdrawn_at is null)`,
      [orgId, contactId, channel, evidence, consent.policyVersion ?? null],
    );
  }
}

type LeadResult = { status: 'created' | 'duplicate'; leadId: string; contactId: string };

/** Creates the lead, or links the contact's existing open lead (logged on its timeline). */
async function createOrLinkLead(tx: Queryable, orgId: string, input: Record<string, unknown>, activity: Record<string, unknown>): Promise<LeadResult> {
  try {
    const leadId = await withSavepoint(tx, () => createLead(tx, orgId, input as never));
    const contactId = (await tx.query<{ contact_id: string }>(`select contact_id from public.leads where id = $1`, [leadId])).rows[0]!.contact_id;
    return { status: 'created', leadId, contactId };
  } catch (e) {
    const code = (e as { code?: string }).code ?? mapDatabaseError(e)?.code;
    if (code !== 'DUPLICATE_LEAD') throw e;
    const d = (e as { details?: { leadId: string; contactId: string } }).details!;
    await tx.query(`insert into public.activities (organization_id, lead_id, activity_type, metadata) values ($1, $2, 'lead.website_resubmitted', $3::jsonb)`, [orgId, d.leadId, JSON.stringify(activity)]);
    return { status: 'duplicate', leadId: d.leadId, contactId: d.contactId };
  }
}

const trimUrl = (v?: string) => (v ? v.slice(0, 2048) : undefined);
const utm = (v?: string) => (v?.trim() ? v.trim().slice(0, 200) : undefined);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ------------------------------------------------------------------ forms
export interface SubmitInput {
  submissionId: string;
  visitorId?: string;
  values: Record<string, string | boolean>;
  consent: boolean;
  pageUrl?: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  elapsedMs?: number;
  website?: string;
}

/** Validates answers against the form definition. Returns cleaned string values. */
export function validateAnswers(fields: FormFieldDef[], values: Record<string, string | boolean>): Record<string, string> {
  const out: Record<string, string> = {};
  const errors: Array<{ path: string; message: string }> = [];
  for (const f of fields) {
    const raw = values[f.key];
    if (f.type === 'checkbox') {
      const checked = raw === true || raw === 'true' || raw === 'on';
      if (f.required && !checked) errors.push({ path: f.key, message: 'Required' });
      if (checked) out[f.key] = 'Yes';
      continue;
    }
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) {
      if (f.required) errors.push({ path: f.key, message: 'Required' });
      continue;
    }
    if (f.type === 'email' && !EMAIL_RE.test(v)) errors.push({ path: f.key, message: 'Enter a valid email address' });
    else if (f.type === 'select' && !f.options.includes(v)) errors.push({ path: f.key, message: 'Choose one of the options' });
    else if (f.type !== 'textarea' && v.length > 300) errors.push({ path: f.key, message: 'Too long' });
    else out[f.key] = v.slice(0, 5000);
  }
  if (errors.length) throw fail(422, 'VALIDATION_FAILED', errors);
  return out;
}

export async function ingestWebsiteSubmission(
  tx: Queryable,
  site: Row,
  form: Row,
  input: SubmitInput,
): Promise<{ status: 'created' | 'duplicate' | 'spam' | 'already_received'; successMessage: string }> {
  const successMessage = form.success_message as string;
  const seen = (await tx.query<{ status: string }>(`select status from public.website_form_submissions where form_id = $1 and client_submission_id = $2`, [form.id, input.submissionId])).rows[0];
  if (seen) return { status: 'already_received', successMessage };

  const insertSubmission = (status: string, leadId: string | null, data: Record<string, string>, consentGiven: boolean) =>
    tx.query(
      `insert into public.website_form_submissions (organization_id, website_id, form_id, client_submission_id, status, lead_id, consent_given, data, page_url)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [site.organization_id, site.id, form.id, input.submissionId, status, leadId, consentGiven, JSON.stringify(data), trimUrl(input.pageUrl) ?? null],
    );

  // Bots: a filled honeypot or an instant submit. Answer "success" so they learn nothing.
  if (input.website?.trim() || (input.elapsedMs !== undefined && input.elapsedMs < 1500)) {
    await insertSubmission('spam', null, {}, false);
    return { status: 'spam', successMessage };
  }

  const fields = form.fields as FormFieldDef[];
  const answers = validateAnswers(fields, input.values);
  const contact: Record<string, string | null> = {};
  const extra: string[] = [];
  let requirements: string[] = [];
  for (const f of fields) {
    const v = answers[f.key];
    if (!v) continue;
    if (f.maps === 'requirements') requirements.push(v);
    else if (f.maps === 'none') extra.push(`${f.label}: ${v}`);
    else contact[f.maps] = f.maps === 'email' ? v.toLowerCase() : v;
  }
  if (!contact.email && !contact.phone) throw fail(422, 'VALIDATION_FAILED', [{ path: fields.find((f) => f.maps === 'email' || f.maps === 'phone')?.key ?? '', message: 'Enter an email or phone number' }]);
  if (contact.fullName && !contact.firstName) {
    const [a, ...b] = contact.fullName.split(/\s+/);
    contact.firstName = a ?? null;
    contact.lastName ??= b.join(' ') || null;
  }
  requirements = [...requirements, ...extra];
  const consent = consentOf(form.consent);
  const consentGiven = consent.enabled && input.consent;

  const lead = await createOrLinkLead(
    tx,
    site.organization_id,
    {
      contact: { firstName: contact.firstName ?? null, lastName: contact.lastName ?? null, email: contact.email ?? null, phone: contact.phone ?? null, company: contact.company ?? null, city: contact.city ?? null },
      title: `Website form: ${form.name}`.slice(0, 200),
      sourceId: await websiteSourceId(tx, site.organization_id),
      requirements: requirements.length ? requirements.join('\n').slice(0, 5000) : undefined,
      utmSource: utm(input.utmSource),
      utmMedium: utm(input.utmMedium) ?? 'website_form',
      utmCampaign: utm(input.utmCampaign),
      referrerUrl: trimUrl(input.referrer),
      landingPageUrl: trimUrl(input.pageUrl),
    },
    { websiteId: site.id, formId: form.id },
  ).catch((e) => {
    // The visitor is still on the page: let them correct the number.
    if ((e as { code?: string }).code === 'INVALID_PHONE') throw fail(422, 'VALIDATION_FAILED', [{ path: fields.find((f) => f.maps === 'phone')?.key ?? '', message: messageFor('INVALID_PHONE') }]);
    throw e;
  });
  if (consentGiven) await recordConsent(tx, site.organization_id, lead.contactId, consent, `Website form "${form.name}" on ${input.pageUrl?.slice(0, 300) ?? site.domain}`);
  await insertSubmission(lead.status, lead.leadId, answers, consentGiven);
  if (site.analytics_enabled && input.visitorId) {
    await tx.query(
      `insert into public.website_events (organization_id, website_id, event_type, visitor_id, utm_source, utm_medium, utm_campaign, form_id) values ($1, $2, 'form_submit', $3, $4, $5, $6, $7)`,
      [site.organization_id, site.id, input.visitorId, utm(input.utmSource) ?? null, utm(input.utmMedium) ?? null, utm(input.utmCampaign) ?? null, form.id],
    );
  }
  return { status: lead.status, successMessage };
}

// ------------------------------------------------------------------ chatbot
const parseConfig = (raw: unknown): AgentConfig => agentConfigSchema.parse(raw ?? {}) as AgentConfig;
const MAX_VISITOR_MESSAGES = 40;
const publicTurns = (turns: TranscriptTurn[]) => turns.filter((t) => t.role === 'agent').map((t) => ({ text: t.text }));

/** The agent's published config, adapted for text chat (no recording disclosure). */
export async function chatbotConfig(tx: Queryable, site: Row): Promise<{ agentId: string; config: AgentConfig } | null> {
  if (!site.chatbot_agent_id) return null;
  const r = (
    await tx.query<Row>(
      `select a.id, v.config from public.agents a join public.agent_versions v on v.id = a.current_version_id
        where a.id = $1 and a.organization_id = $2 and a.status <> 'archived'`,
      [site.chatbot_agent_id, site.organization_id],
    )
  ).rows[0];
  if (!r) return null;
  const config = parseConfig(r.config);
  return { agentId: r.id, config: { ...config, disclosures: { ...config.disclosures, recordingEnabled: false } } };
}

export async function startChat(tx: Queryable, site: Row, input: { visitorId?: string; pageUrl?: string }) {
  const bot = await chatbotConfig(tx, site);
  if (!bot) throw fail(404, 'CHATBOT_NOT_AVAILABLE');
  const { turns, state } = startConversation(bot.config);
  const token = randomBytes(24).toString('base64url');
  const id = (
    await tx.query<{ id: string }>(
      `insert into public.website_chat_sessions (organization_id, website_id, agent_id, config, token_hash, visitor_id, page_url, transcript, state, extraction, status)
       values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11) returning id`,
      [site.organization_id, site.id, bot.agentId, JSON.stringify(bot.config), sha256(token), input.visitorId ?? null, trimUrl(input.pageUrl) ?? null, JSON.stringify(turns), JSON.stringify(state), JSON.stringify(buildExtraction(bot.config, state)), state.ended ? 'completed' : 'active'],
    )
  ).rows[0]!.id;
  if (site.analytics_enabled && input.visitorId) {
    await tx.query(`insert into public.website_events (organization_id, website_id, event_type, visitor_id) values ($1, $2, 'chat_open', $3)`, [site.organization_id, site.id, input.visitorId]);
  }
  return { sessionId: id, token, messages: publicTurns(turns), ended: state.ended };
}

async function loadSession(tx: Queryable, site: Row, sessionId: string, token: string): Promise<Row> {
  const s = (await tx.query<Row>(`select * from public.website_chat_sessions where id = $1 and website_id = $2 for update`, [sessionId, site.id])).rows[0];
  const a = Buffer.from(s?.token_hash ?? '0'.repeat(64), 'hex');
  const b = Buffer.from(sha256(token), 'hex');
  if (!s || a.length !== b.length || !timingSafeEqual(a, b)) throw fail(404, 'CHAT_NOT_FOUND');
  return s;
}

export async function chatReply(tx: Queryable, site: Row, sessionId: string, input: { token: string; text: string }) {
  const s = await loadSession(tx, site, sessionId, input.token);
  if (s.status !== 'active') throw fail(409, 'CHAT_ENDED');
  const config = parseConfig(s.config);
  const docs = s.agent_id ? (await tx.query<{ title: string; content: string }>(`select title, content from public.agent_knowledge_documents where agent_id = $1 and archived_at is null order by created_at`, [s.agent_id])).rows : [];
  const now = new Date().toISOString();
  const result = replyTo(config, buildKnowledge(config, docs), s.state as EngineState, input.text, now);
  const count = (s.message_count as number) + 1;
  let turns = result.turns;
  if (!result.state.ended && count >= MAX_VISITOR_MESSAGES) {
    result.state.ended = true;
    turns = [...turns, { role: 'agent', text: 'Thanks for chatting! Leave your details and our team will follow up.', at: now, basis: 'close:limit' }];
  }
  const transcript: TranscriptTurn[] = [...(s.transcript ?? []), { role: 'caller', text: input.text, at: now }, ...turns];
  await tx.query(
    `update public.website_chat_sessions set transcript = $2::jsonb, state = $3::jsonb, extraction = $4::jsonb, message_count = $5,
            status = $6, ended_at = case when $6 = 'completed' then now() else ended_at end where id = $1`,
    [s.id, JSON.stringify(transcript), JSON.stringify(result.state), JSON.stringify(buildExtraction(config, result.state)), count, result.state.ended ? 'completed' : 'active'],
  );
  return { messages: publicTurns(turns), ended: result.state.ended };
}

export async function chatLead(tx: Queryable, site: Row, sessionId: string, input: { token: string; name: string; email?: string; phone?: string; consent: boolean; website?: string }) {
  const s = await loadSession(tx, site, sessionId, input.token);
  if (s.lead_id) return { status: 'already_received' as const };
  if (input.website?.trim()) return { status: 'spam' as const };
  if (input.email && !EMAIL_RE.test(input.email)) throw fail(422, 'VALIDATION_FAILED', [{ path: 'email', message: 'Enter a valid email address' }]);
  const config = parseConfig(s.config);
  const extraction = buildExtraction(config, s.state as EngineState);
  const [first, ...rest] = input.name.trim().split(/\s+/);
  const lead = await createOrLinkLead(
    tx,
    site.organization_id,
    {
      contact: { firstName: first ?? null, lastName: rest.join(' ') || null, email: input.email?.toLowerCase() || null, phone: input.phone || null },
      title: 'Website chat',
      sourceId: await websiteSourceId(tx, site.organization_id),
      utmMedium: 'website_chat',
      landingPageUrl: s.page_url ?? undefined,
    },
    { websiteId: site.id, chatSessionId: s.id },
  ).catch((e) => {
    if ((e as { code?: string }).code === 'INVALID_PHONE') throw fail(422, 'VALIDATION_FAILED', [{ path: 'phone', message: messageFor('INVALID_PHONE') }]);
    throw e;
  });
  // Never mark Do Not Contact or change an existing lead's outcome from a chat; only fill details.
  const patch = extractionToLeadPatch(extraction) as UpdateLeadInput & { lastCallOutcome?: unknown };
  delete patch.lastCallOutcome;
  if (lead.status === 'created' && Object.keys(patch).length) await updateLead(tx, site.organization_id, lead.leadId, patch);
  const lines = (s.transcript as TranscriptTurn[]).slice(-30).map((t) => `${t.role === 'caller' ? 'Visitor' : 'Assistant'}: ${t.text}`);
  await tx.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, $3)`, [
    site.organization_id,
    lead.leadId,
    `[Website chat on ${site.domain} — automated assistant]\n${extraction.summary}\n\n${lines.join('\n')}`.slice(0, 10000),
  ]);
  const consent = consentOf(site.chatbot_consent);
  if (consent.enabled && input.consent) await recordConsent(tx, site.organization_id, lead.contactId, consent, `Website chat on ${s.page_url?.slice(0, 300) ?? site.domain}`);
  await tx.query(`update public.website_chat_sessions set lead_id = $2 where id = $1`, [s.id, lead.leadId]);
  if (site.analytics_enabled && s.visitor_id) {
    await tx.query(`insert into public.website_events (organization_id, website_id, event_type, visitor_id) values ($1, $2, 'chat_lead', $3)`, [site.organization_id, site.id, s.visitor_id]);
  }
  return { status: lead.status };
}
