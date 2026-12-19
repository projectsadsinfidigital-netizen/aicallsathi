/**
 * Exotel outbound calls (customer-owned account), from Exotel's v1 Call API:
 *  - Connect a number to a call flow: POST https://{cluster}/v1/Accounts/{sid}/Calls/connect.json
 *    (HTTP Basic apiKey:apiToken) with From (the number to call), CallerId (the
 *    customer's ExoPhone), Url (http://my.exotel.com/{sid}/exoml/start_voice/{appId}),
 *    CallType=trans, TimeOut, Record, StatusCallback, StatusCallbackEvents[]
 *    (answered, terminal) and StatusCallbackContentType. Response: { Call: { Sid, Status } }.
 *  - Status callbacks carry CallSid, EventType (answered|terminal), Status
 *    (completed|busy|failed|no-answer|canceled), ConversationDuration, RecordingUrl.
 * Exotel does not sign callbacks, so the callback URL carries a per-call token:
 * HMAC-SHA256(customer's API token, call id). Without the token a request is refused.
 * What the caller hears is the customer's Exotel call flow (App); the AI voice
 * joins through that flow's Voicebot applet (real-time streaming).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CallStatus } from '@voxlead/shared-types';

export const exotelHost = (region: string | undefined) => (region === 'api.exotel.com' ? 'api.exotel.com' : 'api.in.exotel.com');

export function exotelCallbackToken(apiToken: string, callId: string): string {
  return createHmac('sha256', apiToken).update(`exotel-call:${callId}`).digest('hex').slice(0, 40);
}

/** Token in the Voicebot stream URL the customer pastes into their Exotel flow (one per account). */
export function exotelStreamToken(apiToken: string, accountId: string): string {
  return createHmac('sha256', apiToken).update(`exotel-stream:${accountId}`).digest('hex').slice(0, 40);
}

export const EXOTEL_STREAM_PATH = '/api/v1/media/exotel';

/** wss://…/api/v1/media/exotel/<accountId>/<token> for the Voicebot applet. */
export const exotelStreamUrl = (publicApiUrl: string, accountId: string, apiToken: string) =>
  `${publicApiUrl.replace(/^http/, 'ws')}${EXOTEL_STREAM_PATH}/${accountId}/${exotelStreamToken(apiToken, accountId)}`;

export function sameToken(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validExotelToken(apiToken: string, callId: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(exotelCallbackToken(apiToken, callId));
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

const STATUS_MAP: Record<string, CallStatus> = {
  queued: 'queued',
  'in-progress': 'in_progress',
  ringing: 'ringing',
  completed: 'completed',
  busy: 'busy',
  failed: 'failed',
  'no-answer': 'no_answer',
  canceled: 'canceled',
};
export const mapExotelStatus = (s: string | undefined): CallStatus | undefined => (s ? STATUS_MAP[s.toLowerCase()] : undefined);

export interface ExotelCreds {
  accountSid: string;
  region?: string;
  apiKey: string;
  apiToken: string;
}

export async function createExotelCall(
  fetchImpl: typeof fetch,
  creds: ExotelCreds,
  p: { to: string; callerId: string; appId: string; statusUrl: string; record: boolean; callId: string },
): Promise<{ ok: true; sid: string; status: CallStatus } | { ok: false; status: number; message: string }> {
  const body = new URLSearchParams({
    From: p.to,
    CallerId: p.callerId,
    Url: `http://my.exotel.com/${encodeURIComponent(creds.accountSid)}/exoml/start_voice/${encodeURIComponent(p.appId)}`,
    CallType: 'trans',
    TimeOut: '30',
    Record: String(p.record),
    StatusCallback: p.statusUrl,
    'StatusCallbackEvents[0]': 'answered',
    'StatusCallbackEvents[1]': 'terminal',
    StatusCallbackContentType: 'application/json',
    CustomField: p.callId,
  });
  try {
    const res = await fetchImpl(`https://${exotelHost(creds.region)}/v1/Accounts/${encodeURIComponent(creds.accountSid)}/Calls/connect.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${creds.apiKey}:${creds.apiToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    const sid = json.Call?.Sid;
    if (res.status >= 200 && res.status < 300 && typeof sid === 'string') return { ok: true, sid, status: mapExotelStatus(json.Call?.Status) ?? 'queued' };
    const message = json.RestException?.Message ?? json.message ?? `Exotel returned HTTP ${res.status}`;
    return { ok: false, status: res.status, message: String(message).slice(0, 300) };
  } catch {
    return { ok: false, status: 0, message: 'Exotel could not be reached.' };
  }
}
