/**
 * Outbound message adapters, built from the providers' official docs (checked 2026-11-28):
 *  - WhatsApp Cloud API: POST {GRAPH}/{phone-number-id}/messages, Bearer token,
 *    {messaging_product:"whatsapp", to, type:"text", text:{body}} or
 *    {type:"template", template:{name, language:{code}, components:[{type:"body", parameters:[{type:"text", text}]}]}}.
 *    Response: {messages:[{id:"wamid…"}]}.
 *  - Twilio SMS: POST /2010-04-01/Accounts/{sid}/Messages.json (To, From, Body, StatusCallback), HTTP Basic. Response `sid`.
 *  - SendGrid: POST https://api.sendgrid.com/v3/mail/send → 202 Accepted with X-Message-Id header.
 * Errors never include credentials; messages are trimmed.
 */
import { GRAPH } from '../integrations/providers.js';

export type SendResult = { ok: true; providerMessageId: string | null } | { ok: false; message: string; retryable: boolean };

const TIMEOUT = 15_000;
const retryable = (status: number) => status === 0 || status === 429 || status >= 500;

async function post(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<{ status: number; json: Record<string, any>; headers: Headers | null }> {
  try {
    const res = await fetchImpl(url, { ...init, method: 'POST', signal: AbortSignal.timeout(TIMEOUT) });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { status: res.status, json, headers: res.headers };
  } catch {
    return { status: 0, json: {}, headers: null };
  }
}

export interface WhatsAppPayload {
  to: string;
  text?: string;
  template?: { name: string; language: string; params: string[] };
}

export async function sendWhatsApp(fetchImpl: typeof fetch, creds: { accessToken: string; phoneNumberId: string }, p: WhatsAppPayload): Promise<SendResult> {
  const body: Record<string, unknown> = { messaging_product: 'whatsapp', recipient_type: 'individual', to: p.to.replace(/^\+/, '') };
  if (p.template) {
    body.type = 'template';
    body.template = {
      name: p.template.name,
      language: { code: p.template.language },
      ...(p.template.params.length ? { components: [{ type: 'body', parameters: p.template.params.map((text) => ({ type: 'text', text })) }] } : {}),
    };
  } else {
    body.type = 'text';
    body.text = { preview_url: false, body: p.text ?? '' };
  }
  const r = await post(fetchImpl, `${GRAPH}/${encodeURIComponent(creds.phoneNumberId)}/messages`, {
    headers: { Authorization: `Bearer ${creds.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const id = r.json.messages?.[0]?.id;
  if (r.status >= 200 && r.status < 300 && typeof id === 'string') return { ok: true, providerMessageId: id };
  const msg = r.status === 0 ? 'WhatsApp could not be reached.' : `WhatsApp: ${String(r.json.error?.message ?? `HTTP ${r.status}`).slice(0, 300)}`;
  return { ok: false, message: msg, retryable: retryable(r.status) };
}

export async function sendTwilioSms(
  fetchImpl: typeof fetch,
  creds: { accountSid: string; authToken: string },
  p: { to: string; from: string; body: string; statusCallback: string | null },
): Promise<SendResult> {
  const form = new URLSearchParams({ To: p.to, From: p.from, Body: p.body });
  if (p.statusCallback) form.set('StatusCallback', p.statusCallback);
  const r = await post(fetchImpl, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`, {
    headers: { Authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (r.status >= 200 && r.status < 300 && typeof r.json.sid === 'string') return { ok: true, providerMessageId: r.json.sid };
  const msg = r.status === 0 ? 'Twilio could not be reached.' : `Twilio: ${String(r.json.message ?? `HTTP ${r.status}`).slice(0, 300)}`;
  return { ok: false, message: msg, retryable: retryable(r.status) };
}

export async function sendSendgridEmail(
  fetchImpl: typeof fetch,
  apiKey: string,
  p: { from: string; fromName: string | null; to: string; subject: string; text: string; unsubscribeUrl: string; messageId: string },
): Promise<SendResult> {
  const r = await post(fetchImpl, 'https://api.sendgrid.com/v3/mail/send', {
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: p.to }] }],
      from: { email: p.from, ...(p.fromName ? { name: p.fromName } : {}) },
      subject: p.subject,
      content: [{ type: 'text/plain', value: p.text }],
      // RFC 8058 one-click unsubscribe.
      headers: { 'List-Unsubscribe': `<${p.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      custom_args: { voxlead_message_id: p.messageId },
    }),
  });
  if (r.status === 202 || r.status === 200) return { ok: true, providerMessageId: r.headers?.get('x-message-id') ?? null };
  const first = Array.isArray(r.json.errors) ? r.json.errors[0]?.message : null;
  const msg = r.status === 0 ? 'SendGrid could not be reached.' : `SendGrid: ${String(first ?? `HTTP ${r.status}`).slice(0, 300)}`;
  return { ok: false, message: msg, retryable: retryable(r.status) };
}
