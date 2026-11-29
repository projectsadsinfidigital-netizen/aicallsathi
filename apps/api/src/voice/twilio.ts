/**
 * Twilio Programmable Voice, built from the official docs (checked 2026-11-28):
 *  - Create call: POST /2010-04-01/Accounts/{sid}/Calls.json with To, From, Url,
 *    StatusCallback, StatusCallbackEvent (initiated|ringing|answered|completed),
 *    StatusCallbackMethod, Timeout, Record, RecordingStatusCallback. Response `sid`.
 *  - Callbacks carry CallSid, CallStatus (queued|initiated|ringing|in-progress|
 *    completed|busy|failed|no-answer|canceled), CallDuration, RecordingSid/Url.
 *  - X-Twilio-Signature = Base64(HMAC-SHA1(authToken, fullUrl + Σ sorted(name+value))).
 *  - <Gather input="speech"> posts SpeechResult/Confidence to `action`;
 *    actionOnEmptyResult="true" posts even on silence. en-IN is documented for the
 *    experimental_conversations model (which must not use speechTimeout="auto").
 *  - <Say voice="man|woman"> basic voices; <Dial><Number> for transfer.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CallStatus } from '@voxlead/shared-types';

export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

export function validTwilioSignature(authToken: string, url: string, params: Record<string, string>, header: string | undefined): boolean {
  if (!header) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const STATUS_MAP: Record<string, CallStatus> = {
  queued: 'queued',
  initiated: 'initiated',
  ringing: 'ringing',
  'in-progress': 'in_progress',
  completed: 'completed',
  busy: 'busy',
  failed: 'failed',
  'no-answer': 'no_answer',
  canceled: 'canceled',
};
export const mapTwilioStatus = (s: string | undefined): CallStatus | undefined => (s ? STATUS_MAP[s] : undefined);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
export const xmlEscape = esc;

export interface TwimlOptions {
  gatherUrl: string;
  language: string;
  voice: 'man' | 'woman';
}

function gatherAttrs(o: TwimlOptions) {
  const speech =
    o.language === 'en-IN'
      ? `language="en-IN" speechModel="experimental_conversations" speechTimeout="2"`
      : `language="${esc(o.language)}" speechTimeout="auto"`;
  return `input="speech" action="${esc(o.gatherUrl)}" method="POST" actionOnEmptyResult="true" timeout="6" ${speech}`;
}

/** Speak the agent's lines and listen for the reply. */
export function twimlListen(lines: string[], o: TwimlOptions): string {
  const says = lines.map((l) => `<Say voice="${o.voice}">${esc(l)}</Say>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather ${gatherAttrs(o)}>${says}</Gather></Response>`;
}

/** Speak final lines, then transfer to a human or hang up. */
export function twimlFinish(lines: string[], voice: 'man' | 'woman', transferTo?: string | null): string {
  const says = lines.map((l) => `<Say voice="${voice}">${esc(l)}</Say>`).join('');
  const end = transferTo ? `<Dial><Number>${esc(transferTo)}</Number></Dial>` : '<Hangup/>';
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${says}${end}</Response>`;
}

export async function createTwilioCall(
  fetchImpl: typeof fetch,
  creds: { accountSid: string; authToken: string },
  p: { to: string; from: string; answerUrl: string; statusUrl: string; record: boolean; recordingUrl: string },
): Promise<{ ok: true; sid: string; status: CallStatus; degraded?: 'no_events' | 'basic' } | { ok: false; status: number; message: string }> {
  const full = new URLSearchParams({ To: p.to, From: p.from, Url: p.answerUrl, StatusCallback: p.statusUrl, StatusCallbackMethod: 'POST', Timeout: '30', Record: String(p.record) });
  for (const e of ['initiated', 'ringing', 'answered', 'completed']) full.append('StatusCallbackEvent', e);
  if (p.record) full.set('RecordingStatusCallback', p.recordingUrl);
  const first = await postTwilioCall(fetchImpl, creds, full);
  if (first.ok || !isTrialParamError(first)) return first;
  // Twilio "Limited trial" accounts reject optional parameters. Retry with fewer:
  // first keep the end-of-call status callback, then only To / From / Url.
  const reduced = await postTwilioCall(fetchImpl, creds, new URLSearchParams({ To: p.to, From: p.from, Url: p.answerUrl, StatusCallback: p.statusUrl, StatusCallbackMethod: 'POST' }));
  if (reduced.ok) return { ...reduced, degraded: 'no_events' };
  if (!isTrialParamError(reduced)) return reduced;
  const basic = await postTwilioCall(fetchImpl, creds, new URLSearchParams({ To: p.to, From: p.from, Url: p.answerUrl }));
  return basic.ok ? { ...basic, degraded: 'basic' } : basic;
}

/** Twilio's error for parameters a Limited trial account may not use. */
export function isTrialParamError(r: { ok: boolean; message?: string }): boolean {
  return !r.ok && /trial accounts have limited parameter access|disallowed parameters/i.test(r.message ?? '');
}

async function postTwilioCall(
  fetchImpl: typeof fetch,
  creds: { accountSid: string; authToken: string },
  body: URLSearchParams,
): Promise<{ ok: true; sid: string; status: CallStatus } | { ok: false; status: number; message: string }> {
  try {
    const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.status >= 200 && res.status < 300 && typeof json.sid === 'string') return { ok: true, sid: json.sid, status: mapTwilioStatus(json.status) ?? 'queued' };
    // Twilio error bodies carry a human message (e.g. unverified trial number); never credentials.
    return { ok: false, status: res.status, message: String(json.message ?? `Twilio returned HTTP ${res.status}`).slice(0, 300) };
  } catch {
    return { ok: false, status: 0, message: 'Twilio could not be reached.' };
  }
}
