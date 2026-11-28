/**
 * Phase 8: messaging (simulator, WhatsApp Cloud API, Twilio SMS), consent and
 * opt-outs, email unsubscribe, WhatsApp 24-hour window, signed webhooks,
 * Meta / Google lead forms, workflow message actions and the public API.
 */
import { randomBytes } from 'node:crypto';
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scheduler } from '../src/automation/scheduler.js';
import { parseKey } from '../src/integrations/crypto.js';
import { metaSignature } from '../src/messaging/webhooks.js';
import { twilioSignature } from '../src/voice/twilio.js';
import { api, fakeFetch, setupTestApp, tokenFor, type RecordedCall } from './helpers.js';

const PUBLIC = 'https://api.test';
const TWILIO_SID = `AC${'a'.repeat(32)}`;
let app: Express;
let db: Database;
let owner: TestUser;
let sales: TestUser;
let ownerT: string;
let salesT: string;
let orgId: string;
let sim: { id: string; numberId: string };
const calls: RecordedCall[] = [];
let wamid = 0;
const routes: Record<string, unknown> = {
  'GET /v23.0/PNID1': { display_phone_number: '+91 80000 00000', verified_name: 'Acme Homes', quality_rating: 'GREEN' },
  'POST /v23.0/PNID1/messages': () => ({ messages: [{ id: `wamid.${++wamid}` }] }),
  'GET /v23.0/WABA1/message_templates': {
    data: [
      { name: 'welcome_message', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Hi {{1}}, welcome to Acme!' }] },
      { name: 'not_yet', language: 'en', status: 'PENDING', category: 'MARKETING', components: [{ type: 'BODY', text: 'Pending' }] },
    ],
  },
  'GET /v23.0/PAGE1': { id: 'PAGE1', name: 'Acme Page' },
  'GET /v23.0/LG1': { id: 'LG1', field_data: [{ name: 'full_name', values: ['Ravi Kumar'] }, { name: 'email', values: ['ravi@lead.test'] }, { name: 'phone_number', values: ['+919811111111'] }, { name: 'budget', values: ['50 lakh'] }] },
  [`GET /2010-04-01/Accounts/${TWILIO_SID}.json`]: { status: 'active', type: 'Trial', friendly_name: 'Acme' },
  [`GET /2010-04-01/Accounts/${TWILIO_SID}/IncomingPhoneNumbers.json`]: { incoming_phone_numbers: [{ sid: 'PN1', phone_number: '+14155550100', friendly_name: 'US', capabilities: { voice: true, sms: true } }] },
  [`POST /2010-04-01/Accounts/${TWILIO_SID}/Messages.json`]: { sid: 'SM1', status: 'queued' },
};

const O = () => `/organizations/${orgId}`;
const tick = () => (app.locals.scheduler as Scheduler).tick();
const send = (body: object, t = ownerT) => api(app, t).post(`${O()}/messages`, body);
async function newLead(contact: Record<string, unknown>) {
  const res = await api(app, ownerT).post(`${O()}/crm/leads`, { contact: { firstName: 'Asha', ...contact } });
  return { leadId: res.body.data.id as string, contactId: res.body.data.contact.id as string };
}
const consent = (contactId: string, channel: string) => api(app, ownerT).post(`${O()}/contacts/${contactId}/consents`, { channel, purpose: 'Updates about the enquiry', evidence: 'Ticked the WhatsApp/SMS/email box on the form' });
const metaPost = (accountId: string, payload: object, secret: string) => {
  const raw = JSON.stringify(payload);
  return request(app).post(`/api/v1/webhooks/meta/${accountId}`).set('Content-Type', 'application/json').set('X-Hub-Signature-256', metaSignature(secret, Buffer.from(raw))).send(raw);
};

beforeAll(async () => {
  const fake = fakeFetch(routes as Record<string, unknown>, calls);
  ({ app, db } = await setupTestApp({ integrationMode: 'sandbox', credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) }, voice: { publicApiUrl: PUBLIC, maxActiveCallsPerOrg: 5 } }, { providerFetch: fake.fetch }));
  owner = await createTestUser(db, { email: 'owner@msg.test' });
  sales = await createTestUser(db, { email: 'sales@msg.test' });
  ownerT = await tokenFor(owner);
  salesT = await tokenFor(sales);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Msg Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, sales, 'sales_agent');
  const m = (await api(app, ownerT).post(`${O()}/integrations`, { provider: 'mock', environment: 'mock' })).body.data.account;
  sim = { id: m.id, numberId: m.phoneNumbers.find((n: { smsEnabled: boolean }) => n.smsEnabled).id };
});
afterAll(() => db.close());

describe('sending with the simulator', () => {
  it('blocks SMS without consent, sends once consent is recorded, and lists the conversation', async () => {
    const opts = (await api(app, salesT).get(`${O()}/messages/options`)).body.data;
    expect(opts.sms[0]).toMatchObject({ accountId: sim.id, provider: 'mock', numbers: [{ id: sim.numberId }] });
    expect(JSON.stringify(opts)).not.toMatch(/token|secret/i);
    const { leadId, contactId } = await newLead({ phone: '+919800000101' });
    const blocked =await send({ channel: 'sms', providerAccountId: sim.id, leadId, text: 'Hi {{first_name}}' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('MESSAGE_BLOCKED');
    expect(blocked.body.error.details.reasons).toContain('No active sms consent record');
    // Voice consent does not cover SMS.
    await consent(contactId, 'voice');
    expect((await send({ channel: 'sms', providerAccountId: sim.id, leadId, text: 'Hi' })).status).toBe(422);
    await consent(contactId, 'sms');
    const ok = await send({ channel: 'sms', providerAccountId: sim.id, leadId, text: 'Hi {{first_name}}, your visit is confirmed.' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.message).toMatchObject({ status: 'delivered', body: 'Hi Asha, your visit is confirmed.', direction: 'outbound' });
    const list = (await api(app, ownerT).get(`${O()}/conversations?leadId=${leadId}`)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ channel: 'sms', address: '+919800000101', lastMessage: { direction: 'outbound' } });
    const thread = (await api(app, ownerT).get(`${O()}/conversations/${list[0].id}/messages`)).body.data;
    expect(thread.messages).toHaveLength(1);
    // Sales agents only see conversations of leads they can see.
    expect((await api(app, salesT).get(`${O()}/conversations`)).body.data).toHaveLength(0);
    expect((await api(app, salesT).get(`${O()}/conversations/${list[0].id}/messages`)).status).toBe(404);
  });

  it('emails carry a one-click unsubscribe link that suppresses the address', async () => {
    const { leadId, contactId } = await newLead({ email: 'asha@mail.test' });
    await consent(contactId, 'email');
    await api(app, ownerT).post(`${O()}/message-templates`, { channel: 'email', name: 'Brochure', subject: 'Brochure for {{first_name}}', body: 'Hello {{name}}, here is the brochure.' });
    const tpl = (await api(app, ownerT).get(`${O()}/message-templates?channel=email`)).body.data[0];
    const res = await send({ channel: 'email', providerAccountId: sim.id, leadId, templateId: tpl.id });
    expect(res.status).toBe(201);
    expect(res.body.data.message.subject).toBe('Brochure for Asha');
    const link = /https:\/\/api\.test(\/api\/v1\/public\/unsubscribe\/\S+)/.exec(res.body.data.message.body)![1]!;
    expect((await request(app).get(link.replace(/token=[^&]+/, 'token=wrong'))).status).toBe(404);
    const page = await request(app).get(link);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Unsubscribe');
    expect((await request(app).post(link)).status).toBe(200);
    const consents = (await api(app, ownerT).get(`${O()}/contacts/${contactId}/consents`)).body.data;
    expect(consents.find((c: { channel: string }) => c.channel === 'email').withdrawnAt).not.toBeNull();
    const again = await send({ channel: 'email', providerAccountId: sim.id, leadId, text: 'One more thing', subject: 'Hi' });
    expect(again.status).toBe(422);
    expect(again.body.error.details.reasons.join(' ')).toMatch(/suppression list/);
  });
});

describe('WhatsApp Cloud API (your own account)', () => {
  let wa: string;
  const SECRET = 'app-secret-123';
  const inbound = (from: string, id: string, text: string) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '918000000000', phone_number_id: 'PNID1' }, contacts: [{ wa_id: from, profile: { name: 'Meera Shah' } }], messages: [{ from, id, timestamp: '1', type: 'text', text: { body: text } }] } }] }],
  });

  beforeAll(async () => {
    const res = await api(app, ownerT).post(`${O()}/integrations`, {
      provider: 'whatsapp_cloud',
      environment: 'sandbox',
      config: { phoneNumberId: 'PNID1', businessAccountId: 'WABA1' },
      credentials: { accessToken: 'EAAG-token', appSecret: SECRET, verifyToken: 'verify-me' },
    });
    expect(res.body.data).toMatchObject({ ok: true, account: { status: 'connected', providerDetails: { verifiedName: 'Acme Homes' } } });
    wa = res.body.data.account.id;
  });

  it('verifies the webhook subscription with your verify token', async () => {
    const ok = await request(app).get(`/api/v1/webhooks/meta/${wa}?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('12345');
    expect((await request(app).get(`/api/v1/webhooks/meta/${wa}?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`)).status).toBe(403);
  });

  it('records signed inbound messages (once), allows replies inside 24 h, and enforces templates after', async () => {
    expect((await metaPost(wa, inbound('919822222222', 'wamid.in1', 'Is the flat available?'), 'wrong-secret')).status).toBe(403);
    expect((await metaPost(wa, inbound('919822222222', 'wamid.in1', 'Is the flat available?'), SECRET)).status).toBe(200);
    expect((await metaPost(wa, inbound('919822222222', 'wamid.in1', 'Is the flat available?'), SECRET)).status).toBe(200); // retry
    const conv = (await api(app, ownerT).get(`${O()}/conversations?channel=whatsapp`)).body.data[0];
    expect(conv).toMatchObject({ address: '+919822222222', contact: { name: 'Meera Shah' }, unreadCount: 1 });
    expect(conv.replyWindowEndsAt).not.toBeNull();
    const thread = (await api(app, ownerT).get(`${O()}/conversations/${conv.id}/messages`)).body.data;
    expect(thread.messages).toHaveLength(1);
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${conv.leadId}`)).body.data;
    expect(lead.source.key).toBe('whatsapp');

    // Reply inside the window: allowed without a consent record (the contact wrote first).
    calls.length = 0;
    const reply = await send({ channel: 'whatsapp', providerAccountId: wa, conversationId: conv.id, text: 'Yes! When would you like to visit?' });
    expect(reply.status).toBe(201);
    expect(reply.body.data.message.status).toBe('sent');
    const sent = JSON.parse(calls.find((c) => c.url === '/v23.0/PNID1/messages')!.body);
    expect(sent).toMatchObject({ messaging_product: 'whatsapp', to: '919822222222', type: 'text', text: { body: 'Yes! When would you like to visit?' } });

    // Delivery receipts move forward only.
    const status = (s: string) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PNID1' }, statuses: [{ id: reply.body.data.message.providerMessageId ?? `wamid.${wamid}`, status: s }] } }] }] });
    await metaPost(wa, status('read'), SECRET);
    await metaPost(wa, status('delivered'), SECRET);
    const after = (await api(app, ownerT).get(`${O()}/conversations/${conv.id}/messages`)).body.data.messages.at(-1);
    expect(after.status).toBe('read');

    // 24 hours later: free text is blocked; an approved template with consent is allowed.
    await db.query(`update public.conversations set last_inbound_at = now() - interval '2 days' where id = $1`, [conv.id]);
    const late = await send({ channel: 'whatsapp', providerAccountId: wa, conversationId: conv.id, text: 'Following up' });
    expect(late.status).toBe(422);
    expect(late.body.error.details.checks.find((c: { name: string }) => c.name === 'whatsapp_session_window').ok).toBe(false);
    expect((await api(app, ownerT).post(`${O()}/integrations/${wa}/sync-templates`)).body.data.synced).toBe(1);
    const tpl = (await api(app, ownerT).get(`${O()}/message-templates?channel=whatsapp`)).body.data[0];
    expect(tpl).toMatchObject({ name: 'welcome_message', origin: 'synced', variables: ['{{first_name}}'] });
    expect((await send({ channel: 'whatsapp', providerAccountId: wa, conversationId: conv.id, templateId: tpl.id })).status).toBe(422); // no consent yet
    await consent(conv.contact.id, 'whatsapp');
    calls.length = 0;
    const t = await send({ channel: 'whatsapp', providerAccountId: wa, conversationId: conv.id, templateId: tpl.id });
    expect(t.status).toBe(201);
    expect(t.body.data.message.body).toBe('Hi Meera, welcome to Acme!');
    expect(JSON.parse(calls[0]!.body).template).toEqual({ name: 'welcome_message', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Meera' }] }] });
  });

  it('STOP withdraws WhatsApp consent and suppresses the number', async () => {
    await metaPost(wa, inbound('919822222222', 'wamid.in2', 'stop'), SECRET);
    const conv = (await api(app, ownerT).get(`${O()}/conversations?channel=whatsapp`)).body.data[0];
    const res = await send({ channel: 'whatsapp', providerAccountId: wa, conversationId: conv.id, text: 'Sorry to see you go' });
    expect(res.status).toBe(422);
    expect(res.body.error.details.reasons.join(' ')).toMatch(/suppression list/);
    const consents = (await api(app, ownerT).get(`${O()}/contacts/${conv.contact.id}/consents`)).body.data;
    expect(consents.find((c: { channel: string }) => c.channel === 'whatsapp').withdrawnReason).toMatch(/stop/i);
  });
});

describe('Twilio SMS webhooks', () => {
  it('accepts inbound SMS only with a valid signature', async () => {
    const acc = (await api(app, ownerT).post(`${O()}/integrations`, { provider: 'twilio', environment: 'sandbox', config: { accountSid: TWILIO_SID }, credentials: { authToken: 'tw-token' } })).body.data.account;
    const numberId = acc.phoneNumbers[0].id;
    const path = `/api/v1/webhooks/sms/twilio/numbers/${numberId}`;
    const params = { MessageSid: 'SMin1', From: '+14155550199', To: '+14155550100', Body: 'Call me tomorrow' };
    expect((await request(app).post(path).type('form').set('X-Twilio-Signature', 'bad').send(params)).status).toBe(403);
    const ok = await request(app).post(path).type('form').set('X-Twilio-Signature', twilioSignature('tw-token', `${PUBLIC}${path}`, params)).send(params);
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('<Response>');
    const conv = (await api(app, ownerT).get(`${O()}/conversations?channel=sms`)).body.data.find((c: { address: string }) => c.address === '+14155550199');
    expect(conv).toBeTruthy();
  });
});

describe('workflows send messages with a fresh consent check', () => {
  it('a workflow SMS to a new lead without consent is blocked and logged', async () => {
    const wf = (await api(app, ownerT).post(`${O()}/workflows`, { name: 'Welcome SMS', triggerType: 'lead.created', definition: { steps: [{ id: 's1', type: 'action', action: 'send_sms', params: { providerAccountId: sim.id, text: 'Welcome {{first_name}}!' } }] } })).body.data;
    expect((await api(app, ownerT).post(`${O()}/workflows/${wf.id}/publish`)).status).toBe(200);
    await newLead({ phone: '+919800000201' });
    await tick();
    await tick();
    const ex = (await api(app, ownerT).get(`${O()}/workflows/${wf.id}/executions`)).body.data[0];
    // Only the lead created after publishing triggers the workflow.
    expect((await api(app, ownerT).get(`${O()}/workflows/${wf.id}/executions`)).body.data).toHaveLength(1);
    expect(ex.logs.find((l: { stepType: string }) => l.stepType === 'action:send_sms')).toMatchObject({ status: 'blocked' });
    expect(ex.logs.find((l: { stepType: string }) => l.stepType === 'action:send_sms').message).toMatch(/No active sms consent/);
    await api(app, ownerT).post(`${O()}/workflows/${wf.id}/pause`);
  });
});

describe('lead forms', () => {
  it('Meta lead ads: signed leadgen webhook creates the lead once, with no automatic contact', async () => {
    const acc = (await api(app, ownerT).post(`${O()}/integrations`, { provider: 'meta_lead_ads', environment: 'sandbox', config: { pageId: 'PAGE1' }, credentials: { pageAccessToken: 'page-token', appSecret: 'meta-secret', verifyToken: 'v' } })).body.data;
    expect(acc.ok).toBe(true);
    const payload = { object: 'page', entry: [{ id: 'PAGE1', changes: [{ field: 'leadgen', value: { leadgen_id: 'LG1', page_id: 'PAGE1', form_id: 'F1', ad_id: 'AD1' } }] }] };
    expect((await metaPost(acc.account.id, payload, 'nope')).status).toBe(403);
    expect((await metaPost(acc.account.id, payload, 'meta-secret')).status).toBe(200);
    expect((await metaPost(acc.account.id, payload, 'meta-secret')).status).toBe(200);
    const subs = (await api(app, ownerT).get(`${O()}/integrations/${acc.account.id}/lead-submissions`)).body.data;
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ status: 'created', formId: 'F1' });
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${subs[0].leadId}`)).body.data;
    expect(lead).toMatchObject({ contact: { firstName: 'Ravi', lastName: 'Kumar', email: 'ravi@lead.test', phone: '+919811111111' }, source: { key: 'meta_ads' }, utm: { source: 'facebook', campaign: 'AD1' } });
    expect(lead.requirements).toContain('budget: 50 lakh');
    const callsForLead = (await api(app, ownerT).get(`${O()}/calls?leadId=${lead.id}`)).body.data;
    expect(callsForLead.items ?? callsForLead).toHaveLength(0);
    expect((await api(app, ownerT).get(`${O()}/conversations?leadId=${lead.id}`)).body.data).toHaveLength(0);
  });

  it('Google Ads lead forms: key-checked webhook, test leads flagged, idempotent', async () => {
    const acc = (await api(app, ownerT).post(`${O()}/integrations`, { provider: 'google_ads_leads', environment: 'sandbox', credentials: { webhookKey: 'google-key-1234567890' } })).body.data.account;
    const body = { lead_id: 'GL1', form_id: 77, campaign_id: 99, google_key: 'google-key-1234567890', is_test: true, user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Kiran Rao' }, { column_id: 'EMAIL', string_value: 'kiran@lead.test' }, { column_name: 'Preferred city', string_value: 'Pune' }] };
    expect((await request(app).post(`/api/v1/webhooks/google-leads/${acc.id}`).send({ ...body, google_key: 'wrong' })).status).toBe(403);
    expect((await request(app).post(`/api/v1/webhooks/google-leads/${acc.id}`).send(body)).status).toBe(200);
    expect((await request(app).post(`/api/v1/webhooks/google-leads/${acc.id}`).send(body)).status).toBe(200);
    const subs = (await api(app, ownerT).get(`${O()}/integrations/${acc.id}/lead-submissions`)).body.data;
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ status: 'created', isTest: true, formId: '77' });
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${subs[0].leadId}`)).body.data;
    expect(lead.title).toBe('Google Ads lead form (test)');
    expect(lead.requirements).toContain('Preferred city: Pune');
  });
});

describe('public API', () => {
  it('API keys are shown once, scoped, revocable and owner/admin only', async () => {
    expect((await api(app, salesT).post(`${O()}/api-keys`, { name: 'x', scopes: ['leads:read'] })).status).toBe(403);
    const created = await api(app, ownerT).post(`${O()}/api-keys`, { name: 'Website backend', scopes: ['leads:write', 'leads:read'] });
    expect(created.status).toBe(201);
    const key = created.body.data.key as string;
    expect(key).toMatch(/^vxk_/);
    const list = (await api(app, ownerT).get(`${O()}/api-keys`)).body.data;
    expect(JSON.stringify(list)).not.toContain(key);
    expect(list[0].prefix).toBe(key.slice(0, 12));

    expect((await request(app).post('/api/v1/public/leads').send({ email: 'x@y.test' })).status).toBe(401);
    const lead = await request(app)
      .post('/api/v1/public/leads')
      .set('Authorization', `Bearer ${key}`)
      .send({ firstName: 'Nina', phone: '98000 00301', email: 'nina@api.test', utmSource: 'site', consents: [{ channel: 'sms', purpose: 'Updates', evidence: 'Website form checkbox v3' }] });
    expect(lead.status).toBe(201);
    expect(lead.body.data).toMatchObject({ source: 'api', contact: { phone: '+919800000301' } });
    const dup = await request(app).post('/api/v1/public/leads').set('X-Api-Key', key).send({ email: 'nina@api.test' });
    expect(dup.status).toBe(409);
    const got = await request(app).get(`/api/v1/public/leads/${lead.body.data.id}`).set('X-Api-Key', key);
    expect(got.body.data.contact.email).toBe('nina@api.test');
    const page = await request(app).get('/api/v1/public/leads?pageSize=2').set('X-Api-Key', key);
    expect(page.body.data).toMatchObject({ page: 1, pageSize: 2 });
    const consents = (await api(app, ownerT).get(`${O()}/contacts/${(await api(app, ownerT).get(`${O()}/crm/leads/${lead.body.data.id}`)).body.data.contact.id}/consents`)).body.data;
    expect(consents[0]).toMatchObject({ channel: 'sms', source: 'api' });

    const readOnly = (await api(app, ownerT).post(`${O()}/api-keys`, { name: 'Reports', scopes: ['leads:read'] })).body.data;
    expect((await request(app).post('/api/v1/public/leads').set('X-Api-Key', readOnly.key).send({ email: 'z@y.test' })).status).toBe(403);
    await api(app, ownerT).post(`${O()}/api-keys/${created.body.data.id}/revoke`);
    expect((await request(app).get('/api/v1/public/leads').set('X-Api-Key', key)).status).toBe(401);
  });

  it('keys from one organization never reach another organization’s leads', async () => {
    const otherOwner = await createTestUser(db, { email: 'other@msg.test' });
    const otherT = await tokenFor(otherOwner);
    const otherOrg = (await api(app, otherT).post('/organizations', { name: 'Other Co', countryCode: 'IN' })).body.data.organization.id;
    await activateTestSubscription(db, otherOrg, 'business');
    const key = (await api(app, otherT).post(`/organizations/${otherOrg}/api-keys`, { name: 'k', scopes: ['leads:read'] })).body.data.key;
    const { leadId } = await newLead({ phone: '+919800000401' });
    expect((await request(app).get(`/api/v1/public/leads/${leadId}`).set('X-Api-Key', key)).status).toBe(404);
    expect((await api(app, otherT).get(`/organizations/${orgId}/conversations`)).status).toBe(404);
  });
});
