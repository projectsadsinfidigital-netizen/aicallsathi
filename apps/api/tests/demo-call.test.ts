/**
 * Landing-page demo calls: Indian numbers only, consent + OTP before any call,
 * per-number / per-IP limits, OTP lockout, simulated mode, and live mode via a
 * fake Twilio (Verify + Calls) with signed TwiML webhooks in Indian voices.
 */
import type { Database } from '@voxlead/database';
import { createTestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { twilioSignature } from '../src/voice/twilio.js';
import { normalizeIndianMobile } from '@voxlead/validation';
import { api, fakeFetch, setupTestApp, tokenFor, type RecordedCall } from './helpers.js';

const start = (app: Express, body: object) => request(app).post('/api/v1/public/demo-call').send({ consent: true, language: 'en-IN', ...body });
const verify = (app: Express, id: string, token: string, code: string) => request(app).post(`/api/v1/public/demo-call/${id}/verify`).send({ token, code });

describe('phone numbers', () => {
  it('accepts Indian mobiles in common formats only', () => {
    expect(normalizeIndianMobile('98765 43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('+91-98765-43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('098765 43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('919876543210')).toBe('+919876543210');
    expect(normalizeIndianMobile('5876543210')).toBeNull();
    expect(normalizeIndianMobile('+14155550100')).toBeNull();
  });
});

describe('simulated mode (default)', () => {
  let app: Express;
  let db: Database;
  beforeAll(async () => ({ app, db } = await setupTestApp()));
  afterAll(() => db.close());

  it('publishes the config with 10 Indian languages and the consent wording', async () => {
    const res = await request(app).get('/api/v1/public/demo-call/config');
    expect(res.body.data.mode).toBe('simulated');
    expect(res.body.data.languages.map((l: { code: string }) => l.code)).toEqual(['en-IN', 'hi-IN', 'hinglish', 'mr-IN', 'gu-IN', 'bn-IN', 'ta-IN', 'te-IN', 'kn-IN', 'ml-IN']);
    expect(res.body.data.languages[1]).toEqual({ code: 'hi-IN', label: 'Hindi', native: 'हिन्दी' });
    expect(res.body.data.consentText).toMatch(/automated AI demo call/);
  });

  it('requires consent and a valid Indian mobile', async () => {
    expect((await start(app, { phone: '98765 43210', consent: false })).status).toBe(422);
    expect((await start(app, { phone: '12345' })).status).toBe(422);
    expect((await start(app, { phone: '9876543210', language: 'fr-FR' })).status).toBe(422);
  });

  it('shows the code on screen, verifies it and marks the demo simulated', async () => {
    const s = await start(app, { phone: '98765 43210', name: 'Ravi', language: 'hi-IN' });
    expect(s.status).toBe(201);
    expect(s.body.data).toMatchObject({ phoneMasked: '+91 98•••••210' });
    expect(s.body.data.devCode).toMatch(/^\d{6}$/);
    const { requestId, token, devCode } = s.body.data;
    const wrong = await verify(app, requestId, token, devCode === '000000' ? '111111' : '000000');
    expect(wrong.status).toBe(422);
    expect(wrong.body.error).toMatchObject({ code: 'DEMO_OTP_INVALID', details: { attemptsLeft: 4 } });
    expect((await verify(app, requestId, 'x'.repeat(32), devCode)).status).toBe(404);
    const ok = await verify(app, requestId, token, devCode);
    expect(ok.body.data).toEqual({ status: 'simulated', mode: 'simulated', language: 'hi-IN', error: null });
    expect((await request(app).post(`/api/v1/public/demo-call/${requestId}/status`).send({ token })).body.data.status).toBe('simulated');
    // One demo call per number per day.
    expect((await start(app, { phone: '+919876543210' })).body.error.code).toBe('DEMO_LIMIT_REACHED');
  });

  it('locks the code after 5 wrong attempts', async () => {
    const s = (await start(app, { phone: '9123456780' })).body.data;
    const bad = s.devCode === '999999' ? '888888' : '999999';
    for (let n = 0; n < 5; n++) await verify(app, s.requestId, s.token, bad);
    expect((await verify(app, s.requestId, s.token, s.devCode)).body.error.code).toBe('DEMO_OTP_LOCKED');
  });

  it('limits requests per network and ignores bots', async () => {
    // Earlier tests stored 2 requests from this IP today; the limit is 5 per day.
    for (const p of ['9000000001', '9000000002', '9000000003']) expect((await start(app, { phone: p })).status).toBe(201);
    expect((await start(app, { phone: '9000000004' })).body.error.code).toBe('DEMO_LIMIT_REACHED');
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from public.demo_call_requests`);
    const bot = await start(app, { phone: '9000000005', website: 'http://spam' });
    expect(bot.status).toBe(201);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from public.demo_call_requests`)).rows[0]!.n).toBe(rows[0]!.n);
  });

  it('lists requests for Superadmins only', async () => {
    const staff = await createTestUser(db, { email: 'staff@demo.test' });
    const user = await createTestUser(db, { email: 'user@demo.test' });
    await db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
    expect((await api(app, await tokenFor(user)).get('/admin/demo-calls')).status).toBe(403);
    const list = (await api(app, await tokenFor(staff)).get('/admin/demo-calls')).body.data;
    expect(list.find((r: { name: string }) => r.name === 'Ravi')).toMatchObject({ phone: '+919876543210', language: 'hi-IN', status: 'simulated' });
    expect(JSON.stringify(list)).not.toMatch(/token_hash|otp_hash|ip_hash|"token"|devCode/);
  });
});

describe('live mode (fake Twilio)', () => {
  const PUBLIC = 'https://api.demo.test';
  const SID = `AC${'b'.repeat(32)}`;
  const VA = `VA${'c'.repeat(32)}`;
  const TOKEN = 'demo-auth-token';
  const calls: RecordedCall[] = [];
  let app: Express;
  let db: Database;
  beforeAll(async () => {
    // 11:00 IST: inside calling hours.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T05:30:00Z'));
    const fake = fakeFetch(
      {
        [`POST /v2/Services/${VA}/Verifications`]: { status: 'pending' },
        [`POST /v2/Services/${VA}/VerificationCheck`]: (body: string) => ({ status: new URLSearchParams(body).get('Code') === '424242' ? 'approved' : 'pending' }),
        [`POST /2010-04-01/Accounts/${SID}/Calls.json`]: { sid: 'CA_demo_1', status: 'queued' },
      },
      calls,
    );
    ({ app, db } = await setupTestApp(
      { voice: { publicApiUrl: PUBLIC, maxActiveCallsPerOrg: 5 }, demoCall: { mode: 'live', twilio: { accountSid: SID, authToken: TOKEN, fromNumber: '+918000000000', verifyServiceSid: VA } } },
      { providerFetch: fake.fetch },
    ));
  });
  afterAll(() => db.close());
  afterEach(() => void 0);

  const signedPost = (path: string, params: Record<string, string>) =>
    request(app).post(path).type('form').set('X-Twilio-Signature', twilioSignature(TOKEN, `${PUBLIC}${path}`, params)).send(params);

  it('sends a real SMS code, places the call only after it is approved, and speaks Hindi in an Indian voice', async () => {
    const s = await start(app, { phone: '98111 22233', name: 'Meera', language: 'hi-IN' });
    expect(s.status).toBe(201);
    expect(s.body.data.devCode).toBeUndefined();
    const otpCall = calls.find((c) => c.url.endsWith('/Verifications'))!;
    expect(new URLSearchParams(otpCall.body).get('To')).toBe('+919811122233');
    expect(new URLSearchParams(otpCall.body).get('Locale')).toBe('hi');
    expect(calls.some((c) => c.url.endsWith('/Calls.json'))).toBe(false);

    const { requestId, token } = s.body.data;
    expect((await verify(app, requestId, token, '111111')).body.error.code).toBe('DEMO_OTP_INVALID');
    const ok = await verify(app, requestId, token, '424242');
    expect(ok.body.data).toMatchObject({ status: 'calling', mode: 'live' });
    const placed = new URLSearchParams(calls.find((c) => c.url.endsWith('/Calls.json'))!.body);
    expect(placed.get('To')).toBe('+919811122233');
    expect(placed.get('From')).toBe('+918000000000');
    expect(placed.get('Url')).toBe(`${PUBLIC}/api/v1/webhooks/demo-call/${requestId}/twiml?step=0`);

    // Unsigned webhooks are refused.
    expect((await request(app).post(`/api/v1/webhooks/demo-call/${requestId}/twiml?step=0`).type('form').send({})).status).toBe(403);
    const twiml = await signedPost(`/api/v1/webhooks/demo-call/${requestId}/twiml?step=0`, { CallSid: 'CA_demo_1' });
    expect(twiml.status).toBe(200);
    expect(twiml.text).toContain('voice="Polly.Kajal-Neural" language="hi-IN"');
    expect(twiml.text).toContain('नमस्ते Meera!');
    expect(twiml.text).toContain(`<Gather input="speech dtmf" language="hi-IN"`);
    expect(twiml.text).toContain(`step=1`);
    const last = await signedPost(`/api/v1/webhooks/demo-call/${requestId}/twiml?step=3`, { CallSid: 'CA_demo_1' });
    expect(last.text).toContain('<Hangup/>');

    await signedPost(`/api/v1/webhooks/demo-call/${requestId}/status`, { CallSid: 'CA_demo_1', CallStatus: 'in-progress' });
    await signedPost(`/api/v1/webhooks/demo-call/${requestId}/status`, { CallSid: 'CA_demo_1', CallStatus: 'completed' });
    expect((await request(app).post(`/api/v1/public/demo-call/${requestId}/status`).send({ token })).body.data.status).toBe('completed');
  });

  it('refuses live calls outside 9 am – 9 pm IST', async () => {
    vi.setSystemTime(new Date('2026-12-01T17:00:00Z')); // 22:30 IST
    const res = await start(app, { phone: '9822233344' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DEMO_OUTSIDE_HOURS');
    vi.useRealTimers();
  });
});
