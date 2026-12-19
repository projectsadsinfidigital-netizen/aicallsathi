/**
 * MSG91 OTP API (v5), AI Call Sathi's own account. MSG91 creates, sends and checks
 * the code; we never see it. The DLT-approved template must contain ##OTP##.
 *  - send:   POST /api/v5/otp?template_id&mobile&otp_length&otp_expiry   (header authkey)
 *  - verify: GET  /api/v5/otp/verify?otp&mobile                           (header authkey)
 * Mobile numbers are sent as digits with the country code and no "+" (91XXXXXXXXXX).
 */
const BASE = 'https://control.msg91.com/api/v5/otp';

export interface Msg91Creds {
  authKey: string;
  templateId: string;
}

const mobile = (e164: string) => e164.replace(/^\+/, '');

async function call(fetchImpl: typeof fetch, method: 'GET' | 'POST', url: string, authKey: string) {
  try {
    const res = await fetchImpl(url, {
      method,
      headers: { authkey: authKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { httpOk: res.ok, status: res.status, json };
  } catch {
    return { httpOk: false, status: 0, json: { type: 'error', message: 'MSG91 could not be reached.' } as Record<string, any> };
  }
}

const errorText = (r: { status: number; json: Record<string, any> }) => String(r.json.message ?? `MSG91 returned HTTP ${r.status}`).slice(0, 300);

export async function msg91SendOtp(fetchImpl: typeof fetch, c: Msg91Creds, to: string, expiryMinutes: number): Promise<{ ok: true } | { ok: false; message: string }> {
  const q = new URLSearchParams({ template_id: c.templateId, mobile: mobile(to), otp_length: '6', otp_expiry: String(expiryMinutes) });
  const r = await call(fetchImpl, 'POST', `${BASE}?${q}`, c.authKey);
  return r.httpOk && r.json.type === 'success' ? { ok: true } : { ok: false, message: errorText(r) };
}

export async function msg91CheckOtp(fetchImpl: typeof fetch, c: Msg91Creds, to: string, code: string): Promise<'approved' | 'wrong' | 'error'> {
  const q = new URLSearchParams({ otp: code, mobile: mobile(to) });
  const r = await call(fetchImpl, 'GET', `${BASE}/verify?${q}`, c.authKey);
  if (r.httpOk && r.json.type === 'success') return 'approved';
  // Wrong, expired, or already-used codes; anything else (bad auth key, outage) is an error.
  return /not match|invalid otp|expired|already verified|max.*attempt/i.test(String(r.json.message ?? '')) ? 'wrong' : 'error';
}
