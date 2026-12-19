/**
 * Landing-page demo calls, placed from VoxLead's OWN Twilio account (server config),
 * never from a customer's account. Flow: request → SMS OTP (MSG91 or Twilio Verify; shown on
 * screen in simulated mode) → verified → one scripted AI call in the chosen Indian
 * language. Abuse limits: per number, per IP, per hour, and Indian calling hours.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { DEMO_LANGUAGE_INFO, DEMO_SCRIPTS, type DemoLanguage } from '@voxlead/shared-types';
import type { ApiConfig, DemoCallConfig } from '../config.js';
import { xmlEscape } from '../voice/twilio.js';
import { msg91CheckOtp, msg91SendOtp } from './msg91.js';

export const DEMO_CONSENT_TEXT =
  'I agree to receive one automated AI demo call from AI Call Sathi on this number, and to be contacted by the AI Call Sathi team about my enquiry.';

export const DEMO_LIMITS = {
  requestsPerPhonePerDay: 3,
  callsPerPhonePerDay: 1,
  requestsPerIpPerDay: 5,
  liveCallsPerHour: 30,
  otpMinutes: 10,
  otpAttempts: 5,
  /** Live calls only between these hours, India time (TRAI-friendly). */
  callingHoursIst: { from: 9, to: 21 },
};

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const newToken = () => randomBytes(24).toString('base64url');
export const newOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
/** Per-process salt: IPs are only ever stored hashed. */
const IP_SALT = randomBytes(16).toString('hex');
export const hashIp = (ip: string | undefined) => (ip ? sha256(`${IP_SALT}:${ip}`) : null);
export const maskPhone = (e164: string) => `${e164.slice(0, 3)} ${e164.slice(3, 5)}•••••${e164.slice(-3)}`;

export function istHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(now)) % 24;
}
export const withinCallingHours = (now = new Date()) => {
  const h = istHour(now);
  return h >= DEMO_LIMITS.callingHoursIst.from && h < DEMO_LIMITS.callingHoursIst.to;
};

// ------------------------------------------------------------------ Twilio Verify (SMS OTP)
type Creds = NonNullable<DemoCallConfig['twilio']>;
const auth = (c: Creds) => `Basic ${Buffer.from(`${c.accountSid}:${c.authToken}`).toString('base64')}`;
/** Twilio Verify SMS locales we can use for the code message. */
const VERIFY_LOCALE: Partial<Record<DemoLanguage, string>> = { 'hi-IN': 'hi', hinglish: 'hi', 'mr-IN': 'mr', 'gu-IN': 'gu', 'bn-IN': 'bn', 'ta-IN': 'ta', 'te-IN': 'te', 'kn-IN': 'kn', 'ml-IN': 'ml' };

async function verifyPost(fetchImpl: typeof fetch, c: Creds, path: string, body: Record<string, string>) {
  try {
    const res = await fetchImpl(`https://verify.twilio.com/v2/Services/${encodeURIComponent(c.verifyServiceSid!)}/${path}`, {
      method: 'POST',
      headers: { Authorization: auth(c), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: { message: 'Twilio could not be reached.' } as Record<string, any> };
  }
}

export async function sendOtp(fetchImpl: typeof fetch, c: Creds, to: string, lang: DemoLanguage): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!c.verifyServiceSid) return { ok: false, message: 'No SMS code sender: set up MSG91 or a Twilio Verify service in Platform settings.' };
  const r = await verifyPost(fetchImpl, c, 'Verifications', { To: to, Channel: 'sms', Locale: VERIFY_LOCALE[lang] ?? 'en' });
  return r.ok ? { ok: true } : { ok: false, message: String(r.json.message ?? `Twilio Verify returned HTTP ${r.status}`).slice(0, 300) };
}

export async function checkOtp(fetchImpl: typeof fetch, c: Creds, to: string, code: string): Promise<'approved' | 'wrong' | 'error'> {
  if (!c.verifyServiceSid) return 'error';
  const r = await verifyPost(fetchImpl, c, 'VerificationCheck', { To: to, Code: code });
  if (r.ok) return r.json.status === 'approved' ? 'approved' : 'wrong';
  // 404: no pending verification (expired or already used).
  return r.status === 404 ? 'wrong' : 'error';
}

// ------------------------------------------------------------------ code sender (MSG91 first, else Twilio Verify)
type OtpConfig = Pick<ApiConfig, 'demoCall' | 'otpSms'>;

/** Sends the one-time code with MSG91 when it is on in Platform settings, else Twilio Verify. */
export function sendDemoOtp(fetchImpl: typeof fetch, config: OtpConfig, to: string, lang: DemoLanguage) {
  if (config.otpSms) return msg91SendOtp(fetchImpl, config.otpSms, to, DEMO_LIMITS.otpMinutes);
  return sendOtp(fetchImpl, config.demoCall.twilio!, to, lang);
}

export function checkDemoOtp(fetchImpl: typeof fetch, config: OtpConfig, to: string, code: string) {
  if (config.otpSms) return msg91CheckOtp(fetchImpl, config.otpSms, to, code);
  return checkOtp(fetchImpl, config.demoCall.twilio!, to, code);
}

// ------------------------------------------------------------------ TwiML (Indian voices)
export const DEMO_STEPS = 4;

/**
 * Step 0: greeting + question 1 · steps 1–2: next questions · step 3: close and hang up.
 * Each question listens for an answer (speech or keypad); silence moves on too.
 */
/** The agent lines spoken at a step (step 3 = closing line). */
export function demoLines(lang: DemoLanguage, name: string, step: number): string[] {
  const s = DEMO_SCRIPTS[lang];
  if (step >= 3) return [s.close];
  return step === 0 ? [s.greet.replace('{name}', name.trim()).replace(/\s+!/, '!'), s.q1] : step === 1 ? [s.q2] : [s.q3];
}

/** `audioUrls[i]` (Sarvam clip) replaces Twilio's voice for line i when present. */
export function demoTwiml(lang: DemoLanguage, name: string, step: number, nextUrl: string, audioUrls: (string | undefined)[] = []): string {
  const info = DEMO_LANGUAGE_INFO[lang];
  const speak = (t: string, i: number) =>
    audioUrls[i] ? `<Play>${xmlEscape(audioUrls[i])}</Play>` : `<Say voice="${xmlEscape(info.twilioVoice)}" language="${xmlEscape(info.speechLang)}">${xmlEscape(t)}</Say>`;
  const head = '<?xml version="1.0" encoding="UTF-8"?><Response>';
  const lines = demoLines(lang, name, step);
  if (step >= 3) return `${head}${speak(lines[0]!, 0)}<Hangup/></Response>`;
  const gather = `<Gather input="speech dtmf" language="${xmlEscape(info.speechLang)}" speechTimeout="auto" timeout="5" numDigits="1" action="${xmlEscape(nextUrl)}" method="POST" actionOnEmptyResult="true">${lines.map(speak).join('<Pause length="1"/>')}</Gather>`;
  return `${head}${gather}<Redirect method="POST">${xmlEscape(nextUrl)}</Redirect></Response>`;
}
