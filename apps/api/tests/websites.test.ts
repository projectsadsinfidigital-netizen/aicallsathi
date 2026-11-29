/**
 * Phase 9: website integration — domain verification, plan gating, the public
 * widget (origin checks, forms → CRM leads, consent, spam, idempotency), the
 * website chatbot and analytics.
 */
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DnsDeps } from '../src/website/verify.js';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let sales: TestUser;
let ownerT: string;
let salesT: string;
let orgId: string;
let starterOrgId: string;
const txt: Record<string, string[][]> = {};
const dns: DnsDeps = {
  resolveTxt: async (host) => {
    if (txt[host]) return txt[host]!;
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  },
  lookup: async () => [{ address: '10.0.0.5', family: 4 }],
};

const O = (id = orgId) => `/organizations/${id}`;
const ORIGIN = 'http://example.test';
const W = (key: string) => `/api/v1/widget/sites/${key}`;
const widgetPost = (path: string, body: object, origin = ORIGIN) => request(app).post(path).set('Origin', origin).set('Content-Type', 'text/plain').send(JSON.stringify(body));
const widgetGet = (path: string, origin = ORIGIN) => request(app).get(path).set('Origin', origin);
const FORM = {
  name: 'Contact us',
  fields: [
    { key: 'name', label: 'Name', type: 'text', required: true, maps: 'fullName' },
    { key: 'email', label: 'Email', type: 'email', required: true, maps: 'email' },
    { key: 'budget', label: 'Budget', type: 'select', options: ['Under 50L', '50L+'], maps: 'none' },
    { key: 'message', label: 'Message', type: 'textarea', maps: 'requirements' },
  ],
  consent: { enabled: true, channels: ['email'], text: 'I agree to be contacted by email about my enquiry.' },
};

async function connect(domain: string, id = orgId) {
  const res = await api(app, ownerT).post(`${O(id)}/websites`, { name: 'Main site', domain });
  return res;
}

beforeAll(async () => {
  ({ app, db } = await setupTestApp({}, { dns }));
  owner = await createTestUser(db, { email: 'owner@web.test' });
  sales = await createTestUser(db, { email: 'sales@web.test' });
  ownerT = await tokenFor(owner);
  salesT = await tokenFor(sales);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Web Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, sales, 'sales_agent');
  starterOrgId = (await api(app, ownerT).post('/organizations', { name: 'Small Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, starterOrgId, 'starter');
});
afterAll(() => db.close());

describe('connecting and verifying websites', () => {
  let siteId: string;
  let siteKey: string;

  it('normalizes the domain, returns the embed snippet and keeps sales agents out', async () => {
    const res = await connect('https://www.Example.test/contact');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ domain: 'example.test', verified: false, status: 'active', verification: { simulationAllowed: true, dnsRecordName: '_voxlead.example.test' } });
    expect(res.body.data.embedSnippet).toContain(`data-site="${res.body.data.siteKey}"`);
    siteId = res.body.data.id;
    siteKey = res.body.data.siteKey;
    expect((await connect('example.test')).body.error.code).toBe('WEBSITE_DOMAIN_TAKEN');
    expect((await api(app, ownerT).post(`${O()}/websites`, { name: 'x', domain: '10.0.0.1' })).status).toBe(422);
    expect((await api(app, salesT).get(`${O()}/websites`)).status).toBe(403);
  });

  it('the widget refuses an unverified site, then works once verified (simulated in mock mode)', async () => {
    expect((await widgetGet(`${W(siteKey)}/config`)).status).toBe(404);
    const v = await api(app, ownerT).post(`${O()}/websites/${siteId}/verify`, { method: 'simulated' });
    expect(v.status).toBe(200);
    expect(v.body.data).toMatchObject({ verified: true, method: 'simulated', error: null });
    const cfg = await widgetGet(`${W(siteKey)}/config`);
    expect(cfg.status).toBe(200);
    expect(cfg.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(cfg.body.data).toMatchObject({ analytics: true, chatbot: null, forms: [] });
  });

  it('only answers browsers on the verified domain', async () => {
    expect((await widgetGet(`${W(siteKey)}/config`, 'https://evil.test')).status).toBe(403);
    expect((await widgetGet(`${W(siteKey)}/config`, 'http://sub.example.test')).status).toBe(403);
    expect((await request(app).get(`${W(siteKey)}/config`)).status).toBe(403);
    await api(app, ownerT).patch(`${O()}/websites/${siteId}`, { allowSubdomains: true });
    expect((await widgetGet(`${W(siteKey)}/config`, 'http://sub.example.test')).status).toBe(200);
    expect((await widgetGet(`${W('vxs_doesnotexist0000000')}/config`)).status).toBe(404);
  });

  it('verifies a real domain by DNS TXT record; refuses simulation and private file hosts', async () => {
    const res = await connect('acme-homes.com');
    const site = res.body.data;
    expect(site.verification.simulationAllowed).toBe(false);
    expect((await api(app, ownerT).post(`${O()}/websites/${site.id}/verify`, { method: 'simulated' })).body.error.code).toBe('SIMULATED_VERIFICATION_NOT_ALLOWED');
    const file = await api(app, ownerT).post(`${O()}/websites/${site.id}/verify`, { method: 'html_file' });
    expect(file.body.data).toMatchObject({ verified: false });
    expect(file.body.data.error).toMatch(/private or reserved/);
    const missing = await api(app, ownerT).post(`${O()}/websites/${site.id}/verify`, { method: 'dns_txt' });
    expect(missing.body.data.error).toMatch(/No TXT record/);
    txt[site.verification.dnsRecordName] = [['unrelated'], [site.verification.dnsRecordValue]];
    const ok = await api(app, ownerT).post(`${O()}/websites/${site.id}/verify`, { method: 'dns_txt' });
    expect(ok.body.data).toMatchObject({ verified: true, method: 'dns_txt', error: null });
    expect((await api(app, ownerT).delete(`${O()}/websites/${site.id}`)).status).toBe(204);
  });

  it('a disabled site stops answering', async () => {
    await api(app, ownerT).patch(`${O()}/websites/${siteId}`, { status: 'disabled' });
    expect((await widgetGet(`${W(siteKey)}/config`)).status).toBe(404);
    await api(app, ownerT).patch(`${O()}/websites/${siteId}`, { status: 'active' });
  });
});

describe('plan gating', () => {
  it('Starter: one website, no chatbot, no analytics', async () => {
    const first = await connect('starter.test', starterOrgId);
    expect(first.status).toBe(201);
    const second = await connect('second.test', starterOrgId);
    expect(second.status).toBe(402);
    expect(second.body.error.code).toBe('PLAN_LIMIT_REACHED');
    const chat = await api(app, ownerT).patch(`${O(starterOrgId)}/websites/${first.body.data.id}`, { chatbot: { enabled: true } });
    expect(chat.status).toBe(402);
    expect((await api(app, ownerT).get(`${O(starterOrgId)}/websites/${first.body.data.id}/analytics`)).status).toBe(402);
    await api(app, ownerT).post(`${O(starterOrgId)}/websites/${first.body.data.id}/verify`, { method: 'simulated' });
    const ev = await widgetPost(`${W(first.body.data.siteKey)}/events`, { visitorId: 'visitor-abc-123', events: [{ type: 'page_view', path: '/' }] }, 'http://starter.test');
    expect(ev.status).toBe(403);
    expect(ev.body.error.code).toBe('FEATURE_NOT_IN_PLAN');
  });
});

describe('forms → CRM leads', () => {
  let siteId: string;
  let siteKey: string;
  let formId: string;
  const submit = (body: object) => widgetPost(`${W(siteKey)}/forms/${formId}/submissions`, { elapsedMs: 5000, pageUrl: 'http://example.test/contact?ref=x', ...body });

  beforeAll(async () => {
    const list = (await api(app, ownerT).get(`${O()}/websites`)).body.data;
    ({ id: siteId, siteKey } = list.find((s: { domain: string }) => s.domain === 'example.test'));
    const f = await api(app, ownerT).post(`${O()}/websites/${siteId}/forms`, FORM);
    expect(f.status).toBe(201);
    formId = f.body.data.id;
  });

  it('rejects forms without a way to contact the lead', async () => {
    const bad = await api(app, ownerT).post(`${O()}/websites/${siteId}/forms`, { name: 'x', fields: [{ key: 'name', label: 'Name', type: 'text', maps: 'fullName' }] });
    expect(bad.status).toBe(422);
  });

  it('shows active forms in the widget config', async () => {
    const cfg = (await widgetGet(`${W(siteKey)}/config`)).body.data;
    expect(cfg.forms).toHaveLength(1);
    expect(cfg.forms[0]).toMatchObject({ id: formId, name: 'Contact us', consent: { enabled: true } });
  });

  it('creates a website lead with consent evidence, idempotently', async () => {
    const body = { submissionId: 'sub-0000001', values: { name: 'Priya Shah', email: 'Priya@Mail.test', budget: '50L+', message: '3BHK near the metro' }, consent: true, utmSource: 'google' };
    const res = await submit(body);
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ received: true, message: 'Thank you! We will get back to you soon.' });
    expect((await submit(body)).status).toBe(201);
    const subs = (await api(app, ownerT).get(`${O()}/websites/${siteId}/submissions`)).body.data;
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ status: 'created', consentGiven: true, pageUrl: 'http://example.test/contact?ref=x' });
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${subs[0].leadId}`)).body.data;
    expect(lead).toMatchObject({ source: { key: 'website' }, contact: { firstName: 'Priya', lastName: 'Shah', email: 'priya@mail.test' } });
    expect(lead.requirements).toContain('3BHK near the metro');
    expect(lead.requirements).toContain('Budget: 50L+');
    expect(lead.utm).toMatchObject({ source: 'google', medium: 'website_form' });
    const consents = (await api(app, ownerT).get(`${O()}/contacts/${lead.contact.id}/consents`)).body.data;
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ channel: 'email', source: 'web_form' });
    expect(consents[0].evidence).toContain('I agree to be contacted by email');
  });

  it('links a repeat visitor to their open lead and records no consent when the box is not ticked', async () => {
    const res = await submit({ submissionId: 'sub-0000002', values: { name: 'Priya Shah', email: 'priya@mail.test' }, consent: false });
    expect(res.status).toBe(201);
    const subs = (await api(app, ownerT).get(`${O()}/websites/${siteId}/submissions`)).body.data;
    expect(subs[0]).toMatchObject({ status: 'duplicate', consentGiven: false });
    expect(subs[0].leadId).toBe(subs[1].leadId);
    const fresh = await submit({ submissionId: 'sub-0000003', values: { name: 'Ravi', email: 'ravi@mail.test' }, consent: false });
    expect(fresh.status).toBe(201);
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${(await api(app, ownerT).get(`${O()}/websites/${siteId}/submissions`)).body.data[0].leadId}`)).body.data;
    expect((await api(app, ownerT).get(`${O()}/contacts/${lead.contact.id}/consents`)).body.data).toHaveLength(0);
  });

  it('validates answers and quietly drops bots', async () => {
    const invalid = await submit({ submissionId: 'sub-0000004', values: { name: 'A', email: 'not-an-email', budget: 'nope' } });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['budget', 'email']);
    const before = (await api(app, ownerT).get(`${O()}/websites/${siteId}/submissions`)).body.data.length;
    const honeypot = await submit({ submissionId: 'sub-0000005', values: { name: 'Bot', email: 'bot@spam.test' }, website: 'http://spam' });
    const instant = await submit({ submissionId: 'sub-0000006', values: { name: 'Bot', email: 'bot2@spam.test' }, elapsedMs: 100 });
    expect(honeypot.status).toBe(201);
    expect(instant.status).toBe(201);
    const subs = (await api(app, ownerT).get(`${O()}/websites/${siteId}/submissions`)).body.data;
    expect(subs.length).toBe(before + 2);
    expect(subs.slice(0, 2).every((s: { status: string; leadId: string | null }) => s.status === 'spam' && s.leadId === null)).toBe(true);
  });

  it('archived forms stop accepting submissions', async () => {
    const f = (await api(app, ownerT).post(`${O()}/websites/${siteId}/forms`, { ...FORM, name: 'Old form' })).body.data;
    expect((await api(app, ownerT).delete(`${O()}/websites/${siteId}/forms/${f.id}`)).status).toBe(204);
    const res = await widgetPost(`${W(siteKey)}/forms/${f.id}/submissions`, { submissionId: 'sub-0000007', elapsedMs: 5000, values: { name: 'X', email: 'x@mail.test' } });
    expect(res.status).toBe(404);
  });
});

describe('chatbot', () => {
  let siteId: string;
  let siteKey: string;
  let agentId: string;

  beforeAll(async () => {
    const list = (await api(app, ownerT).get(`${O()}/websites`)).body.data;
    ({ id: siteId, siteKey } = list.find((s: { domain: string }) => s.domain === 'example.test'));
    agentId = (await api(app, ownerT).post(`${O()}/agents`, { name: 'Web bot', templateKey: 'real_estate' })).body.data.id;
  });

  it('requires a published agent', async () => {
    expect((await api(app, ownerT).patch(`${O()}/websites/${siteId}`, { chatbot: { enabled: true } })).body.error.code).toBe('CHATBOT_AGENT_REQUIRED');
    expect((await api(app, ownerT).patch(`${O()}/websites/${siteId}`, { chatbot: { enabled: true, agentId } })).body.error.code).toBe('AGENT_NOT_PUBLISHED');
    await api(app, ownerT).post(`${O()}/agents/${agentId}/publish`, {});
    const ok = await api(app, ownerT).patch(`${O()}/websites/${siteId}`, {
      chatbot: { enabled: true, agentId, title: 'Ask us', consent: { enabled: true, channels: ['whatsapp'], text: 'You can contact me on WhatsApp.' } },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.chatbot).toMatchObject({ enabled: true, agentId, title: 'Ask us' });
  });

  it('chats with a visitor and turns contact details into a lead with the transcript', async () => {
    const cfg = (await widgetGet(`${W(siteKey)}/config`)).body.data;
    expect(cfg.chatbot).toMatchObject({ enabled: true, title: 'Ask us' });
    const start = await widgetPost(`${W(siteKey)}/chat`, { visitorId: 'visitor-chat-001', pageUrl: 'http://example.test/' });
    expect(start.status).toBe(201);
    const { sessionId, token, messages } = start.body.data;
    expect(messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(start.body.data)).not.toMatch(/token_hash|config/);
    expect((await widgetPost(`${W(siteKey)}/chat/${sessionId}/messages`, { token: 'x'.repeat(32), text: 'hi' })).status).toBe(404);
    const reply = await widgetPost(`${W(siteKey)}/chat/${sessionId}/messages`, { token, text: 'I am looking for a 2BHK flat' });
    expect(reply.status).toBe(200);
    expect(reply.body.data.messages.length).toBeGreaterThan(0);
    const lead = await widgetPost(`${W(siteKey)}/chat/${sessionId}/lead`, { token, name: 'Meera Iyer', phone: '+919822222222', consent: true });
    expect(lead.status).toBe(201);
    expect((await widgetPost(`${W(siteKey)}/chat/${sessionId}/lead`, { token, name: 'Meera Iyer', phone: '+919822222222' })).status).toBe(201);
    const chats = (await api(app, ownerT).get(`${O()}/websites/${siteId}/chats`)).body.data;
    expect(chats).toHaveLength(1);
    expect(chats[0].leadId).toBeTruthy();
    const l = (await api(app, ownerT).get(`${O()}/crm/leads/${chats[0].leadId}`)).body.data;
    expect(l).toMatchObject({ source: { key: 'website' }, contact: { firstName: 'Meera', phone: '+919822222222' } });
    const notes = (await api(app, ownerT).get(`${O()}/crm/leads/${chats[0].leadId}/notes`)).body.data;
    expect(notes[0].body).toContain('I am looking for a 2BHK flat');
    const consents = (await api(app, ownerT).get(`${O()}/contacts/${l.contact.id}/consents`)).body.data;
    expect(consents.map((c: { channel: string }) => c.channel)).toEqual(['whatsapp']);
  });
});

describe('analytics', () => {
  it('counts visits, sources and conversions without storing query strings', async () => {
    const list = (await api(app, ownerT).get(`${O()}/websites`)).body.data;
    const { id: siteId, siteKey } = list.find((s: { domain: string }) => s.domain === 'example.test');
    const ev = await widgetPost(`${W(siteKey)}/events`, {
      visitorId: 'visitor-ana-001',
      events: [
        { type: 'page_view', path: '/pricing?email=a@b.test', referrer: 'https://www.google.com/search?q=x', utmSource: 'google' },
        { type: 'page_view', path: '/pricing', referrer: 'http://example.test/' },
      ],
    });
    expect(ev.status).toBe(202);
    expect(ev.body.data).toEqual({ accepted: 2 });
    await widgetPost(`${W(siteKey)}/events`, { visitorId: 'visitor-ana-002', events: [{ type: 'page_view', path: '/' }] });
    const a = (await api(app, ownerT).get(`${O()}/websites/${siteId}/analytics?days=7`)).body.data;
    expect(a.totals).toMatchObject({ pageViews: 3, visitors: 2, chats: 1, chatLeads: 1 });
    expect(a.totals.leads).toBeGreaterThanOrEqual(3);
    expect(a.daily).toHaveLength(7);
    expect(a.topPages[0]).toEqual({ path: '/pricing', views: 2 });
    expect(a.topReferrers).toEqual([{ host: 'www.google.com', visits: 1 }]);
    expect(a.utmSources[0]).toMatchObject({ source: 'google', visits: 1 });
    expect((await api(app, ownerT).get(`${O()}/websites/${siteId}/analytics?days=5`)).status).toBe(422);
  });

  it('serves the widget script', async () => {
    const res = await request(app).get('/api/v1/widget/v1.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });
});
