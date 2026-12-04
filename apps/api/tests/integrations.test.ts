/**
 * Integration Manager: credential encryption, environment gating, connection
 * tests for each provider (real adapters, stubbed network), rotation,
 * disconnect/reconnect, numbers, permissions and tenant isolation.
 */
import { randomBytes } from 'node:crypto';
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptCredentials, encryptCredentials, maskSecret, parseKey } from '../src/integrations/crypto.js';
import { api, buildTestApp, fakeFetch, setupTestApp, tokenFor, type RecordedCall } from './helpers.js';

const KEY = randomBytes(32).toString('base64');
const OLD_KEY = randomBytes(32).toString('base64');
const TWILIO_SID = `AC${'a1'.repeat(16)}`;
const TWILIO_TOKEN = 'twilio-secret-token-0123456789abcdef';

describe('credential encryption', () => {
  const keyring = { current: parseKey(KEY) };
  it('round-trips and never stores plaintext', () => {
    const blob = encryptCredentials({ authToken: TWILIO_TOKEN }, keyring, 'org-1', 'acc-1');
    expect(blob.ciphertext).not.toContain('twilio');
    expect(decryptCredentials(blob, keyring, 'org-1', 'acc-1')).toEqual({ authToken: TWILIO_TOKEN });
  });
  it('is bound to its organization and account (cannot be moved between tenants)', () => {
    const blob = encryptCredentials({ k: 'v' }, keyring, 'org-1', 'acc-1');
    expect(() => decryptCredentials(blob, keyring, 'org-2', 'acc-1')).toThrow();
    expect(() => decryptCredentials(blob, keyring, 'org-1', 'acc-2')).toThrow();
    expect(() => decryptCredentials({ ...blob, ciphertext: Buffer.from('tampered').toString('base64') }, keyring, 'org-1', 'acc-1')).toThrow();
  });
  it('decrypts with the previous key during rotation; versions are stable fingerprints', () => {
    const old = { current: parseKey(OLD_KEY) };
    const blob = encryptCredentials({ k: 'v' }, old, 'o', 'a');
    const rotated = { current: parseKey(KEY), previous: parseKey(OLD_KEY) };
    expect(decryptCredentials(blob, rotated, 'o', 'a')).toEqual({ k: 'v' });
    expect(parseKey(OLD_KEY).version).toBe(old.current.version);
    expect(() => parseKey(Buffer.from('short').toString('base64'))).toThrow(/32 bytes/);
  });
  it('masks secrets for display', () => {
    expect(maskSecret('abcdefgh1234')).toBe('••••1234');
    expect(maskSecret('short')).toBe('••••');
  });
});

let app: Express;
let db: Database;
let owner: TestUser;
let manager: TestUser;
let sales: TestUser;
let ownerT: string;
let managerT: string;
let salesT: string;
let orgId: string;
const calls: RecordedCall[] = [];
let twilioToken = TWILIO_TOKEN;

const I = () => `/organizations/${orgId}/integrations`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const basicOk = (header: string | null, user: string, pass: string) => header === `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

beforeAll(async () => {
  const { fetch } = fakeFetch({}, calls);
  // Route by URL with auth checks, following the documented API shapes.
  const providerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    await fetch(input, init);
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization');
    if (url.hostname === 'api.twilio.com') {
      if (!basicOk(auth, TWILIO_SID, twilioToken)) return json(401, { code: 20003, message: 'Authenticate' });
      if (url.pathname.endsWith('/IncomingPhoneNumbers.json')) {
        return json(200, { incoming_phone_numbers: [{ sid: 'PN1', phone_number: '+14155550100', friendly_name: 'SF line', capabilities: { voice: true, sms: true, mms: false } }] });
      }
      return json(200, { sid: TWILIO_SID, status: 'active', type: 'Trial', friendly_name: 'My trial' });
    }
    if (url.hostname === 'api.plivo.com') {
      if (!basicOk(auth, 'MA2025RK4E639VJFZAGV', 'plivo-token')) return json(401, { error: 'not authorized' });
      if (url.pathname.endsWith('/Number/')) return json(200, { objects: [{ number: '14155550111', alias: 'Plivo US', voice_enabled: true, sms_enabled: false }] });
      return json(200, { account_type: 'developer', name: 'Dev', billing_mode: 'prepaid', cash_credits: '1.80900' });
    }
    if (url.hostname === 'api.in.exotel.com' || url.hostname === 'api.exotel.com') {
      return basicOk(auth, 'exo-key', 'exo-token') ? json(200, { Calls: [] }) : json(401, { RestException: { Status: 401 } });
    }
    if (url.hostname === 'api.sarvam.ai') {
      const key = new Headers(init?.headers).get('api-subscription-key');
      return key === 'sarvam-good-key'
        ? json(400, { error: { code: 'invalid_request_error', message: 'input is required' } })
        : json(403, { error: { code: 'invalid_api_key_error', message: 'Invalid API key' } });
    }
    return json(404, {});
  }) as typeof globalThis.fetch;

  ({ app, db } = await setupTestApp({ integrationMode: 'sandbox', credentialsKeyring: { current: parseKey(KEY) } }, { providerFetch }));
  owner = await createTestUser(db);
  manager = await createTestUser(db);
  sales = await createTestUser(db);
  ownerT = await tokenFor(owner);
  managerT = await tokenFor(manager);
  salesT = await tokenFor(sales);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Integrations Co' })).body.data.organization.id;
  await activateTestSubscription(db, orgId);
  await addMemberViaInvitation(db, owner, orgId, manager, 'manager');
  await addMemberViaInvitation(db, owner, orgId, sales, 'sales_agent');
});
afterAll(() => db.close());

describe('catalog and environments', () => {
  it('lists available and planned providers with the server ceiling', async () => {
    const res = await api(app, managerT).get(`${I()}/catalog`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ maxEnvironment: 'sandbox', credentialsEncryptionReady: true });
    const byKey = Object.fromEntries(res.body.data.providers.map((p: { key: string; availability: string }) => [p.key, p.availability]));
    expect(byKey).toMatchObject({ mock: 'available', sarvam: 'available', exotel: 'available', twilio: 'available', plivo: 'available', whatsapp_cloud: 'available', meta_lead_ads: 'available', google_ads_leads: 'available', sendgrid: 'available' });
    expect(JSON.stringify(res.body)).not.toMatch(/"test"/);
  });

  it('refuses live when the server is in sandbox mode, and in mock mode refuses sandbox', async () => {
    const live = await api(app, ownerT).post(I(), { provider: 'twilio', environment: 'live', confirmLive: true, config: { accountSid: TWILIO_SID }, credentials: { authToken: twilioToken } });
    expect(live.status).toBe(403);
    expect(live.body.error.code).toBe('ENVIRONMENT_NOT_ALLOWED');
    const mockApp = buildTestApp(db, { integrationMode: 'mock' });
    const sandbox = await api(mockApp, ownerT).post(I(), { provider: 'twilio', environment: 'sandbox', config: { accountSid: TWILIO_SID }, credentials: { authToken: twilioToken } });
    expect(sandbox.body.error.code).toBe('ENVIRONMENT_NOT_ALLOWED');
  });

  it('live requires explicit confirmation even when allowed', async () => {
    const liveApp = buildTestApp(db, { integrationMode: 'live', credentialsKeyring: { current: parseKey(KEY) } });
    const res = await api(liveApp, ownerT).post(I(), { provider: 'twilio', environment: 'live', config: { accountSid: TWILIO_SID }, credentials: { authToken: twilioToken } });
    expect(res.body.error.code).toBe('LIVE_CONFIRMATION_REQUIRED');
  });

  it('live mode turns the simulator off', async () => {
    const liveApp = buildTestApp(db, { integrationMode: 'live', credentialsKeyring: { current: parseKey(KEY) } });
    const cat = (await api(liveApp, managerT).get(`${I()}/catalog`)).body.data;
    expect(cat.providers.some((p: { key: string }) => p.key === 'mock')).toBe(false);
    expect((await api(liveApp, ownerT).post(I(), { provider: 'mock', environment: 'mock' })).body.error.code).toBe('ENVIRONMENT_NOT_ALLOWED');
  });

  it('cannot store real credentials without the encryption key', async () => {
    const noKey = buildTestApp(db, { integrationMode: 'sandbox', credentialsKeyring: undefined });
    const res = await api(noKey, ownerT).post(I(), { provider: 'twilio', environment: 'sandbox', config: { accountSid: TWILIO_SID }, credentials: { authToken: twilioToken } });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('CREDENTIALS_KEY_NOT_CONFIGURED');
  });
});

describe('connecting providers', () => {
  let twilioId: string;

  it('connects the simulator with fictional numbers', async () => {
    const res = await api(app, ownerT).post(I(), { provider: 'mock', environment: 'mock' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ ok: true, account: { status: 'connected', environment: 'mock', accountOwnershipMode: 'customer_owned', phoneNumberCount: 2 } });
  });

  it('connects Twilio (sandbox): encrypted secret, masked hint, synced numbers, never returns the token', async () => {
    const res = await api(app, ownerT).post(I(), { provider: 'twilio', environment: 'sandbox', config: { accountSid: TWILIO_SID }, credentials: { authToken: twilioToken } });
    expect(res.status).toBe(201);
    twilioId = res.body.data.account.id;
    expect(res.body.data).toMatchObject({
      ok: true,
      message: 'Connected to Twilio (Trial).',
      account: { status: 'connected', credentialHints: { authToken: '••••cdef' }, providerDetails: { accountType: 'Trial' }, phoneNumberCount: 1 },
    });
    expect(JSON.stringify(res.body)).not.toContain(TWILIO_TOKEN);
    const { rows } = await db.query<{ ciphertext: string }>(`select ciphertext from public.provider_credentials where provider_account_id = $1`, [twilioId]);
    expect(rows[0]!.ciphertext).not.toContain('twilio-secret');
    const detail = (await api(app, managerT).get(`${I()}/${twilioId}`)).body.data;
    expect(detail.phoneNumbers[0]).toMatchObject({ e164: '+14155550100', source: 'synced', smsEnabled: true });
    expect(JSON.stringify(detail)).not.toContain(TWILIO_TOKEN);
    expect(calls.find((c) => c.url.startsWith(`/2010-04-01/Accounts/${TWILIO_SID}.json`))).toBeTruthy();
  });

  it('refuses a second Twilio sandbox account and secrets placed in config', async () => {
    expect((await api(app, ownerT).post(I(), { provider: 'twilio', environment: 'sandbox', config: { accountSid: TWILIO_SID }, credentials: { authToken: 'x'.repeat(20) } })).status).toBe(409);
    const leak = await api(app, ownerT).post(I(), { provider: 'plivo', environment: 'sandbox', config: { authId: 'MA2025RK4E639VJFZAGV', authToken: 'plivo-token' } });
    expect(leak.body.error.code).toBe('INVALID_FIELD');
  });

  it('records a failed test when the provider rejects credentials, then recovers on rotation', async () => {
    twilioToken = 'rotated-token-9999';
    const failed = await api(app, ownerT).post(`${I()}/${twilioId}/test`);
    expect(failed.body.data).toMatchObject({ ok: false, message: 'The provider rejected these credentials.', account: { status: 'error', lastTestOk: false } });
    const rotated = await api(app, ownerT).post(`${I()}/${twilioId}/rotate`, { credentials: { authToken: twilioToken } });
    expect(rotated.body.data).toMatchObject({ ok: true, account: { status: 'connected', credentialHints: { authToken: '••••9999' } } });
    const events = rotated.body.data.account.events.map((e: { eventType: string }) => e.eventType);
    expect(events.slice(0, 3)).toEqual(['test_passed', 'rotated', 'test_failed']);
    const audit = await db.query(`select action from public.audit_logs where organization_id = $1 and action like 'integration.%' order by created_at`, [orgId]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['integration.connected', 'integration.rotated']));
  });

  it('connects Plivo, Exotel (manual numbers) and Sarvam', async () => {
    const plivo = await api(app, ownerT).post(I(), { provider: 'plivo', environment: 'sandbox', config: { authId: 'MA2025RK4E639VJFZAGV' }, credentials: { authToken: 'plivo-token' } });
    expect(plivo.body.data).toMatchObject({ ok: true, account: { providerDetails: { accountType: 'developer' }, phoneNumberCount: 1 } });

    const exotel = await api(app, ownerT).post(I(), { provider: 'exotel', environment: 'sandbox', config: { accountSid: 'acme1', region: 'api.in.exotel.com' }, credentials: { apiKey: 'exo-key', apiToken: 'exo-token' } });
    expect(exotel.body.data.ok).toBe(true);
    expect(calls.some((c) => c.url === '/v1/Accounts/acme1/Calls.json?PageSize=1')).toBe(true);
    const id = exotel.body.data.account.id;
    const added = await api(app, ownerT).post(`${I()}/${id}/numbers`, { e164: '+918045678900', friendlyName: 'Bengaluru ExoPhone' });
    expect(added.status).toBe(201);
    expect(added.body.data.phoneNumbers).toEqual([expect.objectContaining({ e164: '+918045678900', source: 'manual' })]);
    expect((await api(app, ownerT).post(`${I()}/${id}/numbers`, { e164: '+918045678900' })).status).toBe(409);
    expect((await api(app, ownerT).post(I(), { provider: 'exotel', environment: 'sandbox', config: { accountSid: 'x', region: 'evil.example.com' }, credentials: { apiKey: 'a', apiToken: 'b' } })).body.error.code).toBe('INVALID_FIELD');

    const badSarvam = await api(app, ownerT).post(I(), { provider: 'sarvam', environment: 'sandbox', credentials: { apiKey: 'nope' } });
    expect(badSarvam.body.data).toMatchObject({ ok: false, message: 'Sarvam rejected this API key.', account: { status: 'error' } });
    const sarvamId = badSarvam.body.data.account.id;
    const fixed = await api(app, ownerT).post(`${I()}/${sarvamId}/rotate`, { credentials: { apiKey: 'sarvam-good-key' } });
    expect(fixed.body.data).toMatchObject({ ok: true, account: { status: 'connected', capabilities: expect.arrayContaining(['text_to_speech']) } });
  });

  it('disconnect deletes the stored credentials; reconnect needs fresh ones', async () => {
    const res = await api(app, ownerT).post(`${I()}/${twilioId}/disconnect`);
    expect(res.body.data).toMatchObject({ status: 'disconnected', credentialHints: {}, phoneNumberCount: 0 });
    expect((await db.query(`select 1 from public.provider_credentials where provider_account_id = $1`, [twilioId])).rows).toHaveLength(0);
    expect((await api(app, ownerT).post(`${I()}/${twilioId}/test`)).body.error.code).toBe('INTEGRATION_DISCONNECTED');
    expect((await api(app, ownerT).post(`${I()}/${twilioId}/reconnect`, { credentials: {} })).body.error.code).toBe('MISSING_FIELD');
    const back = await api(app, ownerT).post(`${I()}/${twilioId}/reconnect`, { credentials: { authToken: twilioToken } });
    expect(back.body.data).toMatchObject({ ok: true, account: { status: 'connected', phoneNumberCount: 1 } });
  });
});

describe('permissions and isolation', () => {
  it('managers can view but not connect; sales agents cannot view', async () => {
    expect((await api(app, managerT).get(I())).status).toBe(200);
    expect((await api(app, managerT).post(I(), { provider: 'mock', environment: 'mock' })).status).toBe(403);
    expect((await api(app, salesT).get(I())).status).toBe(403);
  });

  it('customers can never read the credentials table directly, and other tenants see nothing', async () => {
    const { asUser } = await import('@voxlead/database/testing');
    await expect(asUser(db, owner, (tx) => tx.query(`select * from public.provider_credentials`))).rejects.toMatchObject({ code: '42501' });
    const outsider = await tokenFor(await createTestUser(db));
    expect((await api(app, outsider).get(I())).status).toBe(404);
  });
});
