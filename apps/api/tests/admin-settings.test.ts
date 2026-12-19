/**
 * Superadmin → Platform settings: integration environment, public API URL and the
 * demo-call line, managed from the admin panel instead of .env. Secrets are
 * write-only and encrypted; every change is audited and applies immediately.
 */
import { randomBytes } from 'node:crypto';
import type { Database } from '@voxlead/database';
import { createTestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKey } from '../src/integrations/crypto.js';
import { api, fakeFetch, setupTestApp, tokenFor, type RecordedCall } from './helpers.js';

const SID = `AC${'1'.repeat(32)}`;
const VA = `VA${'2'.repeat(32)}`;
const TOKEN = 'fake-twilio-auth-token-9z8y';
const SARVAM_KEY = 'sk_test_sarvam_key_1234';
const sarvamCalls: string[] = [];
const sarvamKeys: string[] = [];
const MSG91_KEY = 'msg91AuthKeyTest123459876';
const MSG91_TEMPLATE = '6512ab34cd56ef7890123456';
const msg91Calls: RecordedCall[] = [];
const msg91Keys: string[] = [];

let app: Express;
let db: Database;
let staffT: string;
let userT: string;

beforeAll(async () => {
  const fake = fakeFetch({
    [`GET /2010-04-01/Accounts/${SID}.json`]: { friendly_name: 'AI Call Sathi', type: 'Trial', status: 'active' },
    [`GET /v2/Services/${VA}`]: { friendly_name: 'AI Call Sathi demo' },
    [`GET /2010-04-01/Accounts/${SID}/IncomingPhoneNumbers.json`]: { incoming_phone_numbers: [{ phone_number: '+14155550100' }] },
    // Sarvam: the saved key works; any other key is rejected.
    'POST /text-to-speech': (body: string) =>
      sarvamCalls.push(body) && sarvamKeys.at(-1) === SARVAM_KEY
        ? { request_id: 'r', audios: [Buffer.from('RIFF-sample').toString('base64')] }
        : new Response('{"error":{"message":"Invalid API key"}}', { status: 403 }),
    'POST /api/v5/otp': { type: 'success', request_id: 'm1' },
  }, msg91Calls);
  // The fake only sees the body, so record the key header from the real fetch call.
  const inner = fake.fetch;
  fake.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const k = (init?.headers as Record<string, string> | undefined)?.['api-subscription-key'];
    if (k) sarvamKeys.push(k);
    const m = (init?.headers as Record<string, string> | undefined)?.authkey;
    if (m) msg91Keys.push(m);
    return inner(input, init);
  }) as typeof fetch;
  ({ app, db } = await setupTestApp({ credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) } }, { providerFetch: fake.fetch }));
  const staff = await createTestUser(db, { email: 'staff@settings.test' });
  const user = await createTestUser(db, { email: 'user@settings.test' });
  await db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
  [staffT, userT] = await Promise.all([tokenFor(staff), tokenFor(user)]);
});
afterAll(() => db.close());

const A = (t = staffT) => api(app, t);

describe('platform settings', () => {
  it('Superadmins only; starts from .env', async () => {
    expect((await A(userT).get('/admin/settings')).status).toBe(403);
    expect((await A(userT).put('/admin/settings/integration-mode', { mode: 'sandbox' })).status).toBe(403);
    const s = (await A().get('/admin/settings')).body.data;
    expect(s).toMatchObject({
      encryptionReady: true,
      integrationMode: { value: 'mock', source: 'env', envDefault: 'mock' },
      publicApiUrl: { value: null, source: 'env' },
      demoCall: { mode: 'simulated', source: 'env', authTokenHint: null, complete: false },
    });
  });

  it('switches the integration environment immediately; live needs confirmation; null returns to .env', async () => {
    const s = await A().put('/admin/settings/integration-mode', { mode: 'sandbox' });
    expect(s.body.data.integrationMode).toEqual({ value: 'sandbox', source: 'admin', envDefault: 'mock' });
    expect((await request(app).get('/api/v1/health')).body.data?.integrationMode ?? (await request(app).get('/api/v1/health')).body.integrationMode).toBe('sandbox');
    expect((await A().put('/admin/settings/integration-mode', { mode: 'live' })).status).toBe(422);
    expect((await A().put('/admin/settings/integration-mode', { mode: 'live', confirm: 'LIVE' })).body.data.integrationMode.value).toBe('live');
    expect((await A().put('/admin/settings/integration-mode', { mode: null })).body.data.integrationMode).toMatchObject({ value: 'mock', source: 'env' });
  });

  it('sets the public API URL (https only)', async () => {
    expect((await A().put('/admin/settings/public-url', { url: 'http://insecure.test' })).status).toBe(422);
    const r = await A().put('/admin/settings/public-url', { url: 'https://tunnel.example.test/' });
    expect(r.body.data.publicApiUrl).toMatchObject({ value: 'https://tunnel.example.test', source: 'admin' });
  });

  it('stores the demo line with a write-only, encrypted token and turns live calls on', async () => {
    const incomplete = await A().put('/admin/settings/demo-call', { mode: 'live', accountSid: SID });
    expect(incomplete.body.error).toMatchObject({ code: 'DEMO_SETTINGS_INCOMPLETE', details: { missing: ['authToken', 'fromNumber', 'verifyServiceSid'] } });
    expect((await A().put('/admin/settings/demo-call', { mode: 'simulated', accountSid: 'AC123' })).status).toBe(422);

    const res = await A().put('/admin/settings/demo-call', { mode: 'live', accountSid: SID, authToken: TOKEN, fromNumber: '+14155550100', verifyServiceSid: VA });
    expect(res.status).toBe(200);
    expect(res.body.data.demoCall).toEqual({ mode: 'live', source: 'admin', accountSid: SID, authTokenHint: '••••9z8y', fromNumber: '+14155550100', verifyServiceSid: VA, complete: true });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    const row = (await db.query<{ secret: unknown; value: unknown }>(`select secret, value from public.platform_settings where key = 'demo_call'`)).rows[0]!;
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect((await request(app).get('/api/v1/public/demo-call/config')).body.data.mode).toBe('live');

    // Saving again without a token keeps the stored one.
    const again = await A().put('/admin/settings/demo-call', { mode: 'live', accountSid: SID, fromNumber: '+14155550100', verifyServiceSid: VA });
    expect(again.body.data.demoCall).toMatchObject({ authTokenHint: '••••9z8y', complete: true });
  });

  it('tests the Twilio connection without calling or texting anyone', async () => {
    const t = (await A().post('/admin/settings/demo-call/test')).body.data;
    expect(t).toEqual({ account: { ok: true, name: 'AI Call Sathi', type: 'Trial', status: 'active' }, verify: { ok: true, name: 'AI Call Sathi demo' }, fromNumber: { ok: true, kind: 'twilio_number' } });
  });

  it('audits every change and can fall back to .env', async () => {
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from public.audit_logs where action = 'platform.settings_updated'`);
    // 3 integration-mode saves, 1 URL save, 2 demo-line saves (refused requests are not saved).
    expect(rows[0]!.n).toBe(6);
    const cleared = await A().delete('/admin/settings/demo-call');
    expect(cleared.body.data.demoCall).toMatchObject({ mode: 'simulated', source: 'env', complete: false });
    expect((await request(app).get('/api/v1/public/demo-call/config')).body.data.mode).toBe('simulated');
  });

  it('manages the Sarvam demo voice: write-only key, voice choice, sample, on/off', async () => {
    expect((await A().get('/admin/settings')).body.data.demoVoice).toEqual({ enabled: false, source: 'env', apiKeyHint: null, speaker: 'priya' });
    expect((await A(userT).put('/admin/settings/demo-voice', { enabled: true, speaker: 'neha' })).status).toBe(403);
    // On without any key is refused; unknown voices are rejected.
    expect((await A().put('/admin/settings/demo-voice', { enabled: true, speaker: 'neha' })).body.error).toMatchObject({ code: 'DEMO_SETTINGS_INCOMPLETE', details: { missing: ['apiKey'] } });
    expect((await A().put('/admin/settings/demo-voice', { enabled: true, speaker: 'nobody', apiKey: SARVAM_KEY })).status).toBe(422);

    // Sample with a typed (unsaved) key, then with a wrong key.
    const ok = await A().post('/admin/settings/demo-voice/test', { speaker: 'neha', language: 'ta-IN', apiKey: SARVAM_KEY });
    expect(ok.body.data).toEqual({ ok: true, audio: Buffer.from('RIFF-sample').toString('base64') });
    expect(JSON.parse(sarvamCalls.at(-1)!)).toMatchObject({ speaker: 'neha', target_language_code: 'ta-IN', model: 'bulbul:v3' });
    expect((await A().post('/admin/settings/demo-voice/test', { speaker: 'neha', apiKey: 'sk_wrong_key_000' })).body.data).toEqual({ ok: false, error: 'Invalid API key' });

    const on = await A().put('/admin/settings/demo-voice', { enabled: true, speaker: 'neha', apiKey: SARVAM_KEY });
    expect(on.body.data.demoVoice).toEqual({ enabled: true, source: 'admin', apiKeyHint: '••••1234', speaker: 'neha' });
    expect(JSON.stringify(on.body)).not.toContain(SARVAM_KEY);
    const { rows } = await db.query<{ secret: unknown; value: unknown }>(`select secret, value from public.platform_settings where key = 'demo_voice'`);
    expect(JSON.stringify(rows[0])).not.toContain(SARVAM_KEY);
    expect(rows[0]!.value).toEqual({ enabled: true, speaker: 'neha' });

    // The saved key is used for samples; switching voice keeps the key; off keeps it too.
    expect((await A().post('/admin/settings/demo-voice/test', { speaker: 'priya' })).body.data.ok).toBe(true);
    expect((await A().put('/admin/settings/demo-voice', { enabled: true, speaker: 'kavya' })).body.data.demoVoice).toMatchObject({ enabled: true, speaker: 'kavya', apiKeyHint: '••••1234' });
    expect((await A().put('/admin/settings/demo-voice', { enabled: false, speaker: 'kavya' })).body.data.demoVoice).toMatchObject({ enabled: false, apiKeyHint: '••••1234' });
    expect((await A().delete('/admin/settings/demo-voice')).body.data.demoVoice).toEqual({ enabled: false, source: 'env', apiKeyHint: null, speaker: 'priya' });
  });

  it('manages MSG91 OTP SMS: write-only key, test code, and the demo line no longer needs Twilio Verify', async () => {
    expect((await A().get('/admin/settings')).body.data.otpSms).toEqual({ provider: 'twilio', source: 'env', enabled: false, authKeyHint: null, templateId: null });
    expect((await A(userT).put('/admin/settings/otp', { enabled: true, authKey: MSG91_KEY, templateId: MSG91_TEMPLATE })).status).toBe(403);
    expect((await A().put('/admin/settings/otp', { enabled: true, templateId: MSG91_TEMPLATE })).body.error).toMatchObject({ code: 'DEMO_SETTINGS_INCOMPLETE', details: { missing: ['authKey'] } });
    expect((await A().put('/admin/settings/otp', { enabled: true, authKey: 'bad key!', templateId: MSG91_TEMPLATE })).status).toBe(422);

    const on = await A().put('/admin/settings/otp', { enabled: true, authKey: MSG91_KEY, templateId: MSG91_TEMPLATE });
    expect(on.body.data.otpSms).toEqual({ provider: 'msg91', source: 'admin', enabled: true, authKeyHint: '••••9876', templateId: MSG91_TEMPLATE });
    expect(JSON.stringify(on.body)).not.toContain(MSG91_KEY);
    const { rows } = await db.query<{ secret: unknown; value: unknown }>(`select secret, value from public.platform_settings where key = 'otp_sms'`);
    expect(JSON.stringify(rows[0])).not.toContain(MSG91_KEY);

    // Test code goes to the typed staff number with the saved key and template.
    const t = await A().post('/admin/settings/otp/test', { phone: '98765 43210' });
    expect(t.body.data).toEqual({ ok: true });
    const sent = msg91Calls.at(-1)!;
    expect(sent.method).toBe('POST');
    expect(Object.fromEntries(new URLSearchParams(sent.url.split('?')[1]))).toMatchObject({ template_id: MSG91_TEMPLATE, mobile: '919876543210', otp_length: '6' });
    expect(msg91Keys.at(-1)).toBe(MSG91_KEY);

    // With MSG91 on, the live demo line is complete without a Verify Service SID.
    await A().put('/admin/settings/public-url', { url: 'https://tunnel.example.test' });
    const live = await A().put('/admin/settings/demo-call', { mode: 'live', accountSid: SID, authToken: TOKEN, fromNumber: '+14155550100' });
    expect(live.body.data.demoCall).toMatchObject({ mode: 'live', complete: true, verifyServiceSid: null });
    // ...so MSG91 cannot be turned off while live calls depend on it.
    expect((await A().put('/admin/settings/otp', { enabled: false })).body.error).toMatchObject({ code: 'DEMO_SETTINGS_INCOMPLETE', details: { missing: ['verifyServiceSid'] } });
    await A().delete('/admin/settings/demo-call');
    // Saving without a key keeps the stored one.
    expect((await A().put('/admin/settings/otp', { enabled: false })).body.data.otpSms).toMatchObject({ provider: 'twilio', enabled: false, authKeyHint: '••••9876', templateId: MSG91_TEMPLATE });
  });

  it('manages billing keys: write-only secrets, keys must match the mode, providers switch on immediately', async () => {
    const RZP = { keyId: 'rzp_test_AbCdEf12345678', keySecret: 'rzpTestSecretValue7777', webhookSecret: 'rzp-webhook-secret-5555' };
    const STRIPE = { secretKey: 'sk_test_51AbCdEfGhIjKlMnOp4242', webhookSecret: 'whsec_AbCdEfGhIjKlMnOp3131' };
    const webhook = () => request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').send('{"event":"payment.captured"}');
    expect((await A().get('/admin/settings')).body.data.billing).toMatchObject({ mode: 'mock', source: 'env', razorpay: { active: false, keyId: null }, stripe: { active: false } });
    const before = await webhook();
    expect(before.status).not.toBe(200);
    expect(before.body.error.code).not.toBe('INVALID_SIGNATURE');

    expect((await A(userT).put('/admin/settings/billing', { mode: 'sandbox', razorpay: RZP })).status).toBe(403);
    // Incomplete provider, wrong key for the mode, live without confirmation.
    expect((await A().put('/admin/settings/billing', { mode: 'sandbox', razorpay: { keyId: RZP.keyId } })).body.error).toMatchObject({ code: 'BILLING_SETTINGS_INCOMPLETE', details: { provider: 'razorpay', missing: ['keySecret', 'webhookSecret'] } });
    expect((await A().put('/admin/settings/billing', { mode: 'live', confirm: 'LIVE', razorpay: RZP })).body.error).toMatchObject({ code: 'BILLING_KEY_MODE_MISMATCH', details: { provider: 'razorpay', expected: 'rzp_live_' } });
    expect((await A().put('/admin/settings/billing', { mode: 'live' })).body.error.code).toBe('LIVE_CONFIRMATION_REQUIRED');

    const res = await A().put('/admin/settings/billing', { mode: 'sandbox', razorpay: RZP, stripe: STRIPE });
    expect(res.status).toBe(200);
    expect(res.body.data.billing).toMatchObject({
      mode: 'sandbox',
      source: 'admin',
      razorpay: { source: 'admin', keyId: RZP.keyId, keySecretHint: '••••7777', webhookSecretHint: '••••5555', active: true, webhookUrl: 'https://tunnel.example.test/api/v1/webhooks/razorpay' },
      stripe: { source: 'admin', secretKeyHint: '••••4242', webhookSecretHint: '••••3131', active: true },
    });
    const text = JSON.stringify(res.body) + JSON.stringify((await db.query(`select value, secret from public.platform_settings where key = 'billing'`)).rows);
    for (const secret of [RZP.keySecret, RZP.webhookSecret, STRIPE.secretKey, STRIPE.webhookSecret]) expect(text).not.toContain(secret);
    // The live Razorpay provider now checks webhook signatures (no restart).
    expect((await webhook()).body.error.code).toBe('INVALID_SIGNATURE');

    // Saving without secrets keeps them; null removes a provider; delete returns to .env.
    expect((await A().put('/admin/settings/billing', { mode: 'sandbox' })).body.data.billing.razorpay).toMatchObject({ keySecretHint: '••••7777', active: true });
    expect((await A().put('/admin/settings/billing', { mode: 'sandbox', stripe: null })).body.data.billing.stripe).toMatchObject({ source: 'env', secretKeyHint: null, active: false });
    expect((await A().delete('/admin/settings/billing')).body.data.billing).toMatchObject({ mode: 'mock', source: 'env', razorpay: { active: false } });
    expect((await webhook()).body.error.code).not.toBe('INVALID_SIGNATURE');
  });
});

// Builds a second database from all migrations; slow on busy machines.
describe('without an encryption key', { timeout: 120_000 }, () => {
  it('refuses to store secrets', async () => {
    const t = await setupTestApp({ credentialsKeyring: undefined });
    const staff = await createTestUser(t.db, { email: 'staff2@settings.test' });
    await t.db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
    const res = await api(t.app, await tokenFor(staff)).put('/admin/settings/demo-call', { mode: 'simulated', accountSid: SID, authToken: TOKEN });
    expect(res.body.error.code).toBe('ENCRYPTION_KEY_MISSING');
    expect((await api(t.app, await tokenFor(staff)).get('/admin/settings')).body.data.encryptionReady).toBe(false);
    await t.db.close();
  });
});
