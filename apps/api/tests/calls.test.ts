/**
 * Voice calls: guardrails before dialing, the simulator flow, and Twilio end to
 * end with signed webhooks (stubbed network shaped like the documented API).
 */
import { randomBytes } from 'node:crypto';
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKey } from '../src/integrations/crypto.js';
import { exotelCallbackToken } from '../src/voice/exotel.js';
import { twilioSignature } from '../src/voice/twilio.js';
import { api, setupTestApp, tokenFor } from './helpers.js';

const PUBLIC = 'https://voice.test';
const SID = `AC${'b2'.repeat(16)}`;
const TOKEN = 'twilio-auth-token-for-calls-test';

let app: Express;
let db: Database;
let owner: TestUser;
let sales: TestUser;
let ownerT: string;
let salesT: string;
let orgId: string;
let agentId: string;
let mockAccount: { id: string; numberId: string };
let twilioAccount: { id: string; numberId: string };
let twilioCreate: { status: number; body: unknown } = { status: 201, body: { sid: `CA${'c3'.repeat(16)}`, status: 'queued' } };
let exotelAccount: { id: string; numberId: string };
let exotelCreate: { status: number; body: unknown } = { status: 200, body: { Call: { Sid: 'exo-call-sid-1', Status: 'in-progress' } } };
const exotelRequests: Array<{ url: string; body: string; auth: string }> = [];

const C = () => `/organizations/${orgId}/calls`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Posts a Twilio-signed form webhook. */
function twilioPost(path: string, params: Record<string, string>, token = TOKEN) {
  const url = `${PUBLIC}/api/v1/webhooks/voice/twilio${path}`;
  return request(app).post(`/api/v1/webhooks/voice/twilio${path}`).set('X-Twilio-Signature', twilioSignature(token, url, params)).type('form').send(params);
}

async function newLead(token: string, phone: string | null, extra: Record<string, unknown> = {}) {
  const res = await api(app, token).post(`/organizations/${orgId}/crm/leads`, { contact: { firstName: 'Lead', phone, email: `${randomBytes(4).toString('hex')}@x.test` }, ...extra });
  return res.body.data.id as string;
}

beforeAll(async () => {
  const providerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.sarvam.ai') return json(400, { error: { message: 'empty request' } });
    if (url.hostname === 'api.in.exotel.com') {
      if (init?.method === 'POST') {
        exotelRequests.push({ url: url.pathname, body: String(init.body), auth: String((init.headers as Record<string, string>).Authorization) });
        return json(exotelCreate.status, exotelCreate.body);
      }
      return json(200, { Calls: [] });
    }
    if (url.pathname.endsWith('/Calls.json') && init?.method === 'POST') return json(twilioCreate.status, twilioCreate.body);
    if (url.pathname.endsWith('/IncomingPhoneNumbers.json')) return json(200, { incoming_phone_numbers: [{ sid: 'PN1', phone_number: '+14155550100', friendly_name: 'US', capabilities: { voice: true, sms: false } }] });
    if (url.pathname === `/2010-04-01/Accounts/${SID}.json`) return json(200, { sid: SID, status: 'active', type: 'Trial' });
    return json(404, {});
  }) as typeof fetch;
  ({ app, db } = await setupTestApp(
    { integrationMode: 'sandbox', credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) }, voice: { publicApiUrl: PUBLIC, maxActiveCallsPerOrg: 3 } },
    { providerFetch },
  ));
  owner = await createTestUser(db, { email: 'owner@calls.test' });
  sales = await createTestUser(db, { email: 'sales@calls.test' });
  ownerT = await tokenFor(owner);
  salesT = await tokenFor(sales);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Calls Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, sales, 'sales_agent');

  agentId = (await api(app, ownerT).post(`/organizations/${orgId}/agents`, { name: 'Caller', templateKey: 'real_estate' })).body.data.id;
  await api(app, ownerT).post(`/organizations/${orgId}/agents/${agentId}/publish`, {});

  const m = (await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'mock', environment: 'mock' })).body.data.account;
  const mDetail = (await api(app, ownerT).get(`/organizations/${orgId}/integrations/${m.id}`)).body.data;
  mockAccount = { id: m.id, numberId: mDetail.phoneNumbers[0].id };
  const t = (await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'twilio', environment: 'sandbox', config: { accountSid: SID }, credentials: { authToken: TOKEN } })).body.data.account;
  const tDetail = (await api(app, ownerT).get(`/organizations/${orgId}/integrations/${t.id}`)).body.data;
  twilioAccount = { id: t.id, numberId: tDetail.phoneNumbers[0].id };
  const e = (await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'exotel', environment: 'sandbox', config: { accountSid: 'acme1', region: 'api.in.exotel.com', appId: '424242' }, credentials: { apiKey: 'exo-key', apiToken: 'exo-token' } })).body.data.account;
  const eNum = await api(app, ownerT).post(`/organizations/${orgId}/integrations/${e.id}/numbers`, { e164: '+918045678900', friendlyName: 'ExoPhone' });
  exotelAccount = { id: e.id, numberId: eNum.body.data.phoneNumbers[0].id };
  // Exotel AI calls use the customer's own Sarvam account for the voice.
  await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'sarvam', environment: 'sandbox', credentials: { apiKey: 'sarvam-key' } });
});
afterAll(() => db.close());

const startBody = (leadId: string, acc = mockAccount) => ({ leadId, agentId, providerAccountId: acc.id, fromNumberId: acc.numberId, consentConfirmed: true });

describe('Twilio request signatures', () => {
  it("matches Twilio's documented example (auth token 12345)", () => {
    const params = { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' };
    expect(twilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', params)).toBe('0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
  });
});

describe('guardrails before dialing', () => {
  it('requires consent confirmation, a phone, no Do Not Contact and a published agent', async () => {
    const lead = await newLead(ownerT, '+919876500001');
    expect((await api(app, ownerT).post(C(), { ...startBody(lead), consentConfirmed: false })).status).toBe(422);
    const noPhone = await newLead(ownerT, null);
    expect((await api(app, ownerT).post(C(), startBody(noPhone))).body.error.code).toBe('CONTACT_HAS_NO_PHONE');
    const dnc = await newLead(ownerT, '+919876500002');
    const lead2 = (await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${dnc}`)).body.data;
    await api(app, ownerT).patch(`/organizations/${orgId}/crm/contacts/${lead2.contact.id}`, { doNotContact: true });
    expect((await api(app, ownerT).post(C(), startBody(dnc))).body.error.code).toBe('DO_NOT_CONTACT');
    const draft = (await api(app, ownerT).post(`/organizations/${orgId}/agents`, { name: 'Draft', templateKey: 'education' })).body.data.id;
    expect((await api(app, ownerT).post(C(), { ...startBody(lead), agentId: draft })).body.error.code).toBe('AGENT_NOT_PUBLISHED');
  });

  it('refuses languages the provider does not support (Hindi on Twilio)', async () => {
    const hindi = (await api(app, ownerT).post(`/organizations/${orgId}/agents`, { name: 'Hindi', templateKey: 'gym_fitness' })).body.data;
    await api(app, ownerT).patch(`/organizations/${orgId}/agents/${hindi.id}`, { config: { ...hindi.draftConfig, language: 'hi-IN' } });
    await api(app, ownerT).post(`/organizations/${orgId}/agents/${hindi.id}/publish`, {});
    const lead = await newLead(ownerT, '+919876500003');
    const res = await api(app, ownerT).post(C(), { ...startBody(lead, twilioAccount), agentId: hindi.id });
    expect(res.body.error.code).toBe('LANGUAGE_NOT_SUPPORTED_BY_PROVIDER');
  });
});

describe('simulator calls', () => {
  it('runs a full simulated call and writes the results to the CRM', async () => {
    const leadId = await newLead(ownerT, '+919876500010');
    const start = await api(app, ownerT).post(C(), startBody(leadId));
    expect(start.status).toBe(201);
    const callId = start.body.data.id;
    expect(start.body.data).toMatchObject({ status: 'in_progress', environment: 'mock', consentReference: 'manual_attestation', accountOwnershipMode: 'customer_owned', agentVersion: 1 });
    expect(start.body.data.transcript[0].text).toContain('AI assistant');
    let call;
    // property type, location, budget, timeline, home loan, appointment offer, appointment time
    for (const line of ['a 3BHK flat', 'Baner, Pune', '1.2 crore', 'within a month', 'no', 'yes', 'Sunday at 10 am']) {
      call = (await api(app, ownerT).post(`${C()}/${callId}/simulate`, { text: line })).body.data;
    }
    expect(call.status).toBe('completed');
    expect(call).toMatchObject({ disposition: 'interested', extraction: { leadTemperature: 'hot', budget: { amount: 12_000_000 } } });
    expect(call.events.map((e: { eventType: string }) => e.eventType)).toEqual(
      expect.arrayContaining(['call.requested', 'status.initiated', 'status.ringing', 'status.in_progress', 'status.completed', 'call.post_processed']),
    );
    const lead = (await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${leadId}`)).body.data;
    expect(lead).toMatchObject({ budgetAmount: 12_000_000, purchaseTimeline: 'within_1_month', lastCallOutcome: 'interested' });
    const notes = (await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${leadId}/notes`)).body.data;
    expect(notes[0].body).toMatch(/^\[SIMULATED call\]/);
    const acts = (await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${leadId}/activities`)).body.data;
    expect(acts.some((a: { activityType: string }) => a.activityType === 'call.completed')).toBe(true);
    expect((await api(app, ownerT).post(`${C()}/${callId}/simulate`, { text: 'hello?' })).body.error.code).toBe('CALL_NOT_ACTIVE');
  });

  it('records no-answer outcomes on the lead and never marks DNC from simulations', async () => {
    const leadId = await newLead(ownerT, '+919876500011');
    const callId = (await api(app, ownerT).post(C(), startBody(leadId))).body.data.id;
    const ended = (await api(app, ownerT).post(`${C()}/${callId}/simulate/end`, { outcome: 'no_answer' })).body.data;
    expect(ended).toMatchObject({ status: 'no_answer', disposition: 'no_answer' });
    expect((await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${leadId}`)).body.data.lastCallOutcome).toBe('no_answer');

    const optOut = await newLead(ownerT, '+919876500012');
    const c2 = (await api(app, ownerT).post(C(), startBody(optOut))).body.data.id;
    const done = (await api(app, ownerT).post(`${C()}/${c2}/simulate`, { text: 'please stop calling me' })).body.data;
    expect(done).toMatchObject({ status: 'completed', disposition: 'do_not_contact' });
    expect((await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${optOut}`)).body.data.contact.doNotContact).toBe(false);
  });

  it('sales agents call their own leads and only see those calls', async () => {
    const own = await newLead(salesT, '+919876500013');
    expect((await api(app, salesT).post(C(), startBody(own))).status).toBe(201);
    const others = await newLead(ownerT, '+919876500014');
    expect((await api(app, salesT).post(C(), startBody(others))).body.error.code).toBe('LEAD_NOT_FOUND');
    const visible = (await api(app, salesT).get(C())).body.data.items;
    expect(visible.every((c: { lead: { id: string } }) => c.lead.id === own)).toBe(true);
  });

  it('caps concurrent calls per organization', async () => {
    const active = (await api(app, ownerT).get(`${C()}?status=active`)).body.data.items;
    for (const c of active) await api(app, ownerT).post(`${C()}/${c.id}/simulate/end`, { outcome: 'completed' });
    for (let i = 0; i < 3; i++) expect((await api(app, ownerT).post(C(), startBody(await newLead(ownerT, `+91987650003${i}`)))).status).toBe(201);
    const over = await api(app, ownerT).post(C(), startBody(await newLead(ownerT, '+919876500039')));
    expect(over.status).toBe(429);
    for (const c of (await api(app, ownerT).get(`${C()}?status=active`)).body.data.items) await api(app, ownerT).post(`${C()}/${c.id}/simulate/end`, { outcome: 'failed' });
  });
});

describe('Twilio calls (signed webhooks)', () => {
  let callId: string;
  let callSid: string;
  let leadId: string;

  it('places the call through Twilio and waits for provider-confirmed status', async () => {
    leadId = await newLead(ownerT, '+14155550123');
    const res = await api(app, ownerT).post(C(), startBody(leadId, twilioAccount));
    expect(res.status).toBe(201);
    callId = res.body.data.id;
    callSid = res.body.data.providerCallId;
    expect(res.body.data).toMatchObject({ status: 'queued', provider: 'twilio', environment: 'sandbox', providerCallId: expect.stringMatching(/^CA/) });
  });

  it('rejects unsigned or mis-signed webhooks', async () => {
    expect((await request(app).post(`/api/v1/webhooks/voice/twilio/calls/${callId}/answer`).type('form').send({ CallSid: callSid })).status).toBe(403);
    expect((await twilioPost(`/calls/${callId}/answer`, { CallSid: callSid }, 'wrong-token')).status).toBe(403);
  });

  it('answers with disclosure + question and listens for speech', async () => {
    await twilioPost('/status', { CallSid: callSid, CallStatus: 'ringing' });
    await twilioPost('/status', { CallSid: callSid, CallStatus: 'in-progress' });
    const res = await twilioPost(`/calls/${callId}/answer`, { CallSid: callSid, CallStatus: 'in-progress' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/xml');
    expect(res.text).toContain('<Gather input="speech"');
    expect(res.text).toContain('language="en-IN" speechModel="experimental_conversations"');
    expect(res.text).toContain('actionOnEmptyResult="true"');
    expect(res.text).toContain(`action="${PUBLIC}/api/v1/webhooks/voice/twilio/calls/${callId}/gather"`);
    expect(res.text).toMatch(/AI assistant calling on behalf of Calls Co/);
  });

  it('runs the conversation turn by turn; silence re-prompts; a real opt-out is honoured', async () => {
    const silent = await twilioPost(`/calls/${callId}/gather`, { CallSid: callSid, SpeechResult: '' });
    expect(silent.text).toContain("Sorry, I didn&apos;t catch that.");
    const bye = await twilioPost(`/calls/${callId}/gather`, { CallSid: callSid, SpeechResult: 'Do not call me again', Confidence: '0.9' });
    expect(bye.text).toContain('<Hangup/>');
    // Provider-confirmed completion (duplicate delivered twice).
    await twilioPost('/status', { CallSid: callSid, CallStatus: 'completed', CallDuration: '42' });
    await twilioPost('/status', { CallSid: callSid, CallStatus: 'completed', CallDuration: '42' });
    const call = (await api(app, ownerT).get(`${C()}/${callId}`)).body.data;
    expect(call).toMatchObject({ status: 'completed', durationSeconds: 42, disposition: 'do_not_contact' });
    expect(call.events.filter((e: { eventType: string }) => e.eventType === 'status.completed')).toHaveLength(1);
    expect((await api(app, ownerT).get(`/organizations/${orgId}/crm/leads/${leadId}`)).body.data.contact.doNotContact).toBe(true);
    // Late / out-of-order callbacks never move a finished call backwards.
    await twilioPost('/status', { CallSid: callSid, CallStatus: 'ringing' });
    expect((await api(app, ownerT).get(`${C()}/${callId}`)).body.data.status).toBe('completed');
    const usage = await db.query(`select quantity from public.provider_usage where call_id = $1`, [callId]);
    expect(Number(usage.rows[0]!.quantity)).toBe(42);
  });

  it('records provider refusals (e.g. unverified trial numbers) as failed calls', async () => {
    twilioCreate = { status: 400, body: { code: 21219, message: 'The number +14155550124 is unverified. Trial accounts may only make calls to verified numbers.' } };
    const res = await api(app, ownerT).post(C(), startBody(await newLead(ownerT, '+14155550124'), twilioAccount));
    expect(res.body.data).toMatchObject({ status: 'failed', disposition: 'failed', failureReason: expect.stringContaining('unverified') });
    twilioCreate = { status: 201, body: { sid: `CA${'d4'.repeat(16)}`, status: 'queued' } };
  });

  it('answers inbound calls with the number’s agent and creates the lead', async () => {
    const set = await api(app, ownerT).patch(`/organizations/${orgId}/integrations/${twilioAccount.id}/numbers/${twilioAccount.numberId}`, { inboundAgentId: agentId });
    expect(set.body.data.inboundWebhookUrl).toBe(`${PUBLIC}/api/v1/webhooks/voice/twilio/numbers/${twilioAccount.numberId}/voice`);
    const sid = `CA${'e5'.repeat(16)}`;
    const res = await twilioPost(`/numbers/${twilioAccount.numberId}/voice`, { CallSid: sid, From: '+447700900123', To: '+14155550100', CallStatus: 'ringing', Direction: 'inbound' });
    expect(res.text).toContain('<Gather input="speech"');
    const calls = (await api(app, ownerT).get(`${C()}?status=active`)).body.data.items;
    const inbound = calls.find((c: { direction: string }) => c.direction === 'inbound');
    expect(inbound).toMatchObject({ fromNumber: '+447700900123', lead: { name: '+447700900123' } });
    const detail = (await api(app, ownerT).get(`${C()}/${inbound.id}`)).body.data;
    expect(detail.consentReference).toBe('inbound_call');
    await twilioPost('/status', { CallSid: sid, CallStatus: 'completed', CallDuration: '15' });
    expect((await api(app, ownerT).get(`${C()}/${inbound.id}`)).body.data.status).toBe('completed');
  });

  it('refuses real calls when no public URL is configured', async () => {
    const { buildTestApp } = await import('./helpers.js');
    const noUrl = buildTestApp(db, { integrationMode: 'sandbox', credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) }, voice: { maxActiveCallsPerOrg: 3 } });
    const res = await api(noUrl, ownerT).post(C(), startBody(await newLead(ownerT, '+14155550125'), twilioAccount));
    expect(res.body.error.code).toBe('PUBLIC_API_URL_REQUIRED');
  });

  it('is invisible to other tenants', async () => {
    const t = await tokenFor(await createTestUser(db));
    expect((await api(app, t).get(`${C()}/${callId}`)).status).toBe(404);
  });
});

describe('Exotel calls (customer-owned account, tokened callbacks)', () => {
  let callId: string;
  const statusPath = (id: string, token: string) => `/api/v1/webhooks/voice/exotel/calls/${id}/status/${token}`;

  it('connects the lead to the customer\'s Exotel call flow from their ExoPhone', async () => {
    const leadId = await newLead(ownerT, '+919876543210');
    const res = await api(app, ownerT).post(C(), startBody(leadId, exotelAccount));
    expect(res.status).toBe(201);
    callId = res.body.data.id;
    expect(res.body.data).toMatchObject({ provider: 'exotel', environment: 'sandbox', providerCallId: 'exo-call-sid-1' });
    const sent = exotelRequests.at(-1)!;
    expect(sent.url).toBe('/v1/Accounts/acme1/Calls/connect.json');
    expect(sent.auth).toBe(`Basic ${Buffer.from('exo-key:exo-token').toString('base64')}`);
    const form = new URLSearchParams(sent.body);
    expect(form.get('From')).toBe('+919876543210');
    expect(form.get('CallerId')).toBe('+918045678900');
    expect(form.get('Url')).toBe('http://my.exotel.com/acme1/exoml/start_voice/424242');
    expect(form.get('StatusCallback')).toBe(`${PUBLIC}${statusPath(callId, exotelCallbackToken('exo-token', callId))}`);
    expect(form.get('CustomField')).toBe(callId);
  });

  it('refuses callbacks without the per-call token or with another call\'s sid', async () => {
    expect((await request(app).post(statusPath(callId, 'nope')).send({ CallSid: 'exo-call-sid-1', EventType: 'terminal', Status: 'completed' })).status).toBe(403);
    expect((await request(app).post(statusPath(callId, exotelCallbackToken('other-token', callId))).send({ Status: 'completed' })).status).toBe(403);
    expect((await request(app).post(statusPath(callId, exotelCallbackToken('exo-token', callId))).send({ CallSid: 'someone-else', EventType: 'terminal', Status: 'completed' })).status).toBe(403);
    expect((await api(app, ownerT).get(`${C()}/${callId}`)).body.data.status).not.toBe('completed');
  });

  it('applies answered and terminal events (JSON), once', async () => {
    const path = statusPath(callId, exotelCallbackToken('exo-token', callId));
    expect((await request(app).post(path).send({ CallSid: 'exo-call-sid-1', EventType: 'answered', Status: 'in-progress' })).status).toBe(204);
    expect((await api(app, ownerT).get(`${C()}/${callId}`)).body.data.status).toBe('in_progress');
    const done = { CallSid: 'exo-call-sid-1', EventType: 'terminal', Status: 'completed', ConversationDuration: 37, RecordingUrl: 'https://recordings.exotel.com/acme1/rec.mp3' };
    expect((await request(app).post(path).send(done)).status).toBe(204);
    expect((await request(app).post(path).send(done)).status).toBe(204);
    const detail = (await api(app, ownerT).get(`${C()}/${callId}`)).body.data;
    expect(detail).toMatchObject({ status: 'completed', durationSeconds: 37 });
  });

  it('maps a busy terminal callback (form body) and records provider refusals as failed', async () => {
    exotelCreate = { status: 200, body: { Call: { Sid: 'exo-call-sid-busy', Status: 'queued' } } };
    const busy = (await api(app, ownerT).post(C(), startBody(await newLead(ownerT, '+919876543211'), exotelAccount))).body.data.id;
    const res = await request(app).post(statusPath(busy, exotelCallbackToken('exo-token', busy))).type('form').send({ CallSid: 'exo-call-sid-busy', EventType: 'terminal', Status: 'busy' });
    expect(res.status).toBe(204);
    expect((await api(app, ownerT).get(`${C()}/${busy}`)).body.data.status).toBe('busy');

    exotelCreate = { status: 403, body: { RestException: { Status: 403, Message: 'Insufficient balance' } } };
    const refused = await api(app, ownerT).post(C(), startBody(await newLead(ownerT, '+919876543212'), exotelAccount));
    expect(refused.body.data).toMatchObject({ status: 'failed', failureReason: 'Insufficient balance' });
    exotelCreate = { status: 200, body: { Call: { Sid: 'exo-call-sid-2', Status: 'queued' } } };
  });

  it('needs the call flow (App) ID and validates it', async () => {
    const bad = await api(app, ownerT).post(`/organizations/${orgId}/integrations`, { provider: 'exotel', environment: 'sandbox', config: { accountSid: 'acme1', region: 'api.in.exotel.com', appId: 'abc' }, credentials: { apiKey: 'k', apiToken: 't' } });
    expect(bad.body.error.code).toBe('INVALID_FIELD');
    // An Exotel account connected without a flow ID cannot place AI calls.
    await db.query(`update public.provider_accounts set config = config - 'appId' where id = $1`, [exotelAccount.id]);
    const res = await api(app, ownerT).post(C(), startBody(await newLead(ownerT, '+919876543213'), exotelAccount));
    expect(res.body.error.code).toBe('EXOTEL_FLOW_REQUIRED');
    await db.query(`update public.provider_accounts set config = config || '{"appId":"424242"}'::jsonb where id = $1`, [exotelAccount.id]);
  });
});
