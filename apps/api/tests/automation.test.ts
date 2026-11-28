/**
 * Phase 7: consent evidence, the pre-call compliance guard, campaign dialing
 * (simulator lines), emergency stop, workflows (triggers, conditions, delays,
 * logs, webhook trigger) and appointment slot reservation.
 */
import { randomBytes } from 'node:crypto';
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scheduler } from '../src/automation/scheduler.js';
import { parseKey } from '../src/integrations/crypto.js';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let sales: TestUser;
let ownerT: string;
let salesT: string;
let orgId: string;
let agentId: string;
let line: { id: string; numberId: string };

const O = () => `/organizations/${orgId}`;
const tick = () => (app.locals.scheduler as Scheduler).tick();
const ALL_DAY = { timezone: 'UTC', windowStart: '00:00', windowEnd: '23:59', windowDays: [1, 2, 3, 4, 5, 6, 7] };

async function newLead(phone: string | null, extra: Record<string, unknown> = {}) {
  const res = await api(app, ownerT).post(`${O()}/crm/leads`, { contact: { firstName: 'Lead', phone, email: `${randomBytes(4).toString('hex')}@x.test` }, ...extra });
  return { leadId: res.body.data.id as string, contactId: res.body.data.contact.id as string };
}
const consent = (contactId: string) =>
  api(app, ownerT).post(`${O()}/contacts/${contactId}/consents`, { channel: 'voice', purpose: 'Property enquiry follow-up', evidence: 'Ticked the call-me box on the enquiry form', policyVersion: 'v1' });

beforeAll(async () => {
  ({ app, db } = await setupTestApp({ integrationMode: 'sandbox', credentialsKeyring: { current: parseKey(randomBytes(32).toString('base64')) }, voice: { publicApiUrl: 'https://voice.test', maxActiveCallsPerOrg: 5 } }));
  owner = await createTestUser(db, { email: 'owner@auto.test' });
  sales = await createTestUser(db, { email: 'sales@auto.test' });
  ownerT = await tokenFor(owner);
  salesT = await tokenFor(sales);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Auto Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, sales, 'sales_agent');
  agentId = (await api(app, ownerT).post(`${O()}/agents`, { name: 'Caller', templateKey: 'real_estate' })).body.data.id;
  await api(app, ownerT).post(`${O()}/agents/${agentId}/publish`, {});
  const m = (await api(app, ownerT).post(`${O()}/integrations`, { provider: 'mock', environment: 'mock' })).body.data.account;
  line = { id: m.id, numberId: (await api(app, ownerT).get(`${O()}/integrations/${m.id}`)).body.data.phoneNumbers[0].id };
});
afterAll(() => db.close());

describe('consent evidence and the compliance guard', () => {
  it('stores consent per channel with evidence, and withdrawal keeps the record', async () => {
    const { contactId } = await newLead('+919800000001');
    const rec = await consent(contactId);
    expect(rec.status).toBe(201);
    expect(rec.body.data).toMatchObject({ channel: 'voice', policyVersion: 'v1', withdrawnAt: null, capturedBy: owner.id });
    expect((await consent(contactId)).status).toBe(409); // one active per channel
    const sms = await api(app, ownerT).post(`${O()}/contacts/${contactId}/consents`, { channel: 'sms', purpose: 'Reminders', evidence: 'Verbal on call' });
    expect(sms.status).toBe(201);
    const w = await api(app, ownerT).post(`${O()}/contacts/${contactId}/consents/${rec.body.data.id}/withdraw`, { reason: 'Asked to stop' });
    expect(w.body.data.withdrawnAt).not.toBeNull();
    const list = (await api(app, ownerT).get(`${O()}/contacts/${contactId}/consents`)).body.data;
    expect(list).toHaveLength(2);
    expect((await consent(contactId)).status).toBe(201); // can be re-granted after withdrawal
  });

  it('preview reports every check; suppression blocks', async () => {
    const { contactId } = await newLead('+919800000002');
    let r = (await api(app, ownerT).get(`${O()}/contacts/${contactId}/communication-check?providerAccountId=${line.id}`)).body.data;
    expect(r.allowed).toBe(false);
    expect(r.checks.find((c: { name: string }) => c.name === 'consent').ok).toBe(false);
    await consent(contactId);
    r = (await api(app, ownerT).get(`${O()}/contacts/${contactId}/communication-check?providerAccountId=${line.id}`)).body.data;
    expect(r.allowed).toBe(true);
    expect(r.checks.map((c: { name: string }) => c.name)).toEqual(
      expect.arrayContaining(['consent', 'suppression_list', 'do_not_contact', 'country_rules', 'provider_capability', 'organization_permissions', 'subscription_entitlements', 'provider_account_status', 'usage_limits']),
    );
    expect((await api(app, salesT).post(`${O()}/suppression-list`, { value: '+91 98000 00002' })).status).toBe(403);
    expect((await api(app, ownerT).post(`${O()}/suppression-list`, { value: '+91 98000 00002', reason: 'Complaint' })).status).toBe(201);
    r = (await api(app, ownerT).get(`${O()}/contacts/${contactId}/communication-check?providerAccountId=${line.id}`)).body.data;
    expect(r.allowed).toBe(false);
    expect(r.checks.find((c: { name: string }) => c.name === 'suppression_list').ok).toBe(false);
  });

  it('manual calls to suppressed numbers are blocked even with confirmation', async () => {
    const { leadId } = await newLead('+919800000003');
    await api(app, ownerT).post(`${O()}/suppression-list`, { value: '+919800000003' });
    const res = await api(app, ownerT).post(`${O()}/calls`, { leadId, agentId, providerAccountId: line.id, fromNumberId: line.numberId, consentConfirmed: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('COMMUNICATION_BLOCKED');
  });
});

describe('campaigns', () => {
  let campaignId: string;
  const leads: Record<string, string> = {};

  it('creates a draft; adding leads never dials', async () => {
    const res = await api(app, ownerT).post(`${O()}/campaigns`, { name: 'Spring', agentId, providerAccountId: line.id, fromNumberId: line.numberId, countryCode: 'IN', ...ALL_DAY, concurrency: 5, retryDelayMinutes: 15 });
    expect(res.status).toBe(201);
    campaignId = res.body.data.id;
    for (const [k, phone] of [['a', '+919811000001'], ['b', '+919811000002'], ['c', '+919811000003'], ['noConsent', '+919811000004'], ['foreign', '+14155550123']] as const) {
      const l = await newLead(phone);
      leads[k] = l.leadId;
      if (k !== 'noConsent') await consent(l.contactId);
    }
    const add = await api(app, ownerT).post(`${O()}/campaigns/${campaignId}/leads`, { leadIds: Object.values(leads) });
    expect(add.body.data.added).toBe(5);
    expect((await tick()).dialed).toBe(0); // draft: nothing happens
    expect(salesT).toBeTruthy();
    expect((await api(app, salesT).post(`${O()}/campaigns/${campaignId}/start`, {})).status).toBe(403);
  });

  it('dials consented leads inside the window and skips the rest with reasons', async () => {
    const start = await api(app, ownerT).post(`${O()}/campaigns/${campaignId}/start`, {});
    expect(start.body.data.status).toBe('running');
    const t = await tick();
    expect(t.dialed).toBe(3);
    expect(t.blocked).toBe(2);
    const cl = (await api(app, ownerT).get(`${O()}/campaigns/${campaignId}/leads`)).body.data as Array<{ leadId: string; status: string; skipReasons: string[]; attempts: number; lastCallId: string | null }>;
    const by = (k: string) => cl.find((x) => x.leadId === leads[k])!;
    expect(by('noConsent')).toMatchObject({ status: 'skipped' });
    expect(by('noConsent').skipReasons.join(' ')).toMatch(/consent/i);
    expect(by('foreign').status).toBe('skipped');
    for (const k of ['a', 'b', 'c']) {
      expect(['completed', 'retry_wait']).toContain(by(k).status);
      expect(by(k).attempts).toBe(1);
      expect(by(k).lastCallId).toBeTruthy();
    }
    const c = (await api(app, ownerT).get(`${O()}/campaigns/${campaignId}`)).body.data;
    expect(c.stats.calls).toBe(3);
    // Retries wait their delay: an immediate second pass dials nothing.
    expect((await tick()).dialed).toBe(0);
  });

  it('pause stops dialing; emergency stop stops everything', async () => {
    await api(app, ownerT).post(`${O()}/campaigns/${campaignId}/pause`, {});
    expect((await api(app, ownerT).patch(`${O()}/campaigns/${campaignId}`, { concurrency: 2 })).body.data.concurrency).toBe(2);
    await api(app, ownerT).post(`${O()}/campaigns/${campaignId}/resume`, {});
    const res = await api(app, ownerT).post(`${O()}/campaigns/emergency-stop`, { reason: 'Test' });
    expect(res.body.data.stopped).toBe(1);
    const c = (await api(app, ownerT).get(`${O()}/campaigns/${campaignId}`)).body.data;
    expect(c.status).toBe('stopped');
    expect(c.stats.pending + c.stats.retry_wait).toBe(0);
    expect((await api(app, ownerT).post(`${O()}/campaigns/${campaignId}/resume`, {})).body.error.code).toBe('CAMPAIGN_INVALID_STATE');
  });
});

describe('workflows', () => {
  it('runs lead.created → tag, condition branch, delay, with logs', async () => {
    const tag = (await api(app, ownerT).post(`${O()}/crm/tags`, { name: 'Auto', color: '#22c55e' })).body.data;
    const wf = await api(app, ownerT).post(`${O()}/workflows`, {
      name: 'New lead',
      triggerType: 'lead.created',
      definition: {
        steps: [
          { id: 's1', type: 'action', action: 'add_tag', params: { tagId: tag.id } },
          { id: 's2', type: 'condition', condition: { field: 'stage', op: 'eq', value: 'new' }, then: [{ id: 's3', type: 'action', action: 'create_task', params: { title: 'Welcome call' } }], else: [] },
          { id: 's4', type: 'delay', minutes: 60 },
          { id: 's5', type: 'action', action: 'notify', params: { message: 'Day-later check' } },
        ],
      },
    });
    expect(wf.status).toBe(201);
    const id = wf.body.data.id;
    // Drafts never run.
    await newLead('+919822000001');
    await tick();
    const none = await api(app, ownerT).get(`${O()}/workflows/${id}/executions`);
    expect(none.body.error ?? null).toBeNull();
    expect(none.body.data).toHaveLength(0);

    const pub = await api(app, ownerT).post(`${O()}/workflows/${id}/publish`, {});
    expect(pub.body.data).toMatchObject({ status: 'active', currentVersion: 1, hasUnpublishedChanges: false });
    const { leadId } = await newLead('+919822000002');
    await tick();
    const [exec] = (await api(app, ownerT).get(`${O()}/workflows/${id}/executions`)).body.data;
    expect(exec).toMatchObject({ status: 'waiting', leadId, eventType: 'lead.created' });
    expect(exec.logs.map((l: { stepId: string }) => l.stepId)).toEqual(expect.arrayContaining(['s1', 's2', 's3', 's4']));
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${leadId}`)).body.data;
    expect(lead.tags.map((t: { id: string }) => t.id)).toContain(tag.id);
    const tasks = (await api(app, ownerT).get(`${O()}/crm/tasks?leadId=${leadId}`)).body.data;
    expect(tasks.some((t: { title: string }) => t.title === 'Welcome call')).toBe(true);

    // Paused workflows ignore new events.
    await api(app, ownerT).post(`${O()}/workflows/${id}/pause`, {});
    await newLead('+919822000003');
    await tick();
    expect((await api(app, ownerT).get(`${O()}/workflows/${id}/executions`)).body.data).toHaveLength(1);
  });

  it('refuses unavailable triggers', async () => {
    const res = await api(app, ownerT).post(`${O()}/workflows`, { name: 'Web', triggerType: 'website.form_submitted' });
    expect(res.body.error.code).toBe('TRIGGER_NOT_AVAILABLE');
  });

  it('workflow calls still pass the consent check at call time', async () => {
    const wf = (
      await api(app, ownerT).post(`${O()}/workflows`, {
        name: 'Call new leads',
        triggerType: 'lead.created',
        definition: { steps: [{ id: 'c1', type: 'action', action: 'call', params: { agentId, providerAccountId: line.id, fromNumberId: line.numberId } }] },
      })
    ).body.data;
    await api(app, ownerT).post(`${O()}/workflows/${wf.id}/publish`, {});
    const { leadId } = await newLead('+919822000010'); // no consent record
    await tick();
    const [exec] = (await api(app, ownerT).get(`${O()}/workflows/${wf.id}/executions`)).body.data;
    expect(exec.leadId).toBe(leadId);
    expect(exec.logs.some((l: { status: string; message: string }) => l.status !== 'ok' && /consent/i.test(l.message))).toBe(true);
    const calls = (await api(app, ownerT).get(`${O()}/calls?pageSize=100`)).body.data.items as Array<{ lead: { id: string } | null; leadId?: string }>;
    expect(calls.filter((c) => (c.lead?.id ?? c.leadId) === leadId)).toHaveLength(0);
    await api(app, ownerT).post(`${O()}/workflows/${wf.id}/archive`, {});
  });

  it('webhook trigger: secret token required, payload creates a lead', async () => {
    const res = await api(app, ownerT).post(`${O()}/workflows`, {
      name: 'Inbound form',
      triggerType: 'webhook.received',
      definition: { steps: [{ id: 'w1', type: 'action', action: 'create_lead', params: {} }] },
    });
    const { id, webhookToken } = res.body.data;
    expect(webhookToken).toBeTruthy();
    await api(app, ownerT).post(`${O()}/workflows/${id}/publish`, {});
    const path = `/api/v1/webhooks/workflows/${id}`;
    expect((await request(app).post(`${path}?token=wrong`).send({ name: 'X' })).status).toBe(403);
    expect((await request(app).post(path).set('X-VoxLead-Token', webhookToken).send({ name: 'Web Lead', email: 'web.lead@x.test' })).status).toBe(202);
    await tick();
    const [exec] = (await api(app, ownerT).get(`${O()}/workflows/${id}/executions`)).body.data;
    expect(exec.status).toBe('completed');
    expect(exec.leadId).toBeTruthy();
    const lead = (await api(app, ownerT).get(`${O()}/crm/leads/${exec.leadId}`)).body.data;
    expect(lead.contact.email).toBe('web.lead@x.test');
  });
});

describe('appointments', () => {
  const hours = Object.fromEntries(['1', '2', '3', '4', '5', '6', '7'].map((d) => [d, [['09:00', '17:00']]]));
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const at = (hhmm: string) => `${day}T${hhmm}:00Z`;
  let calendarId: string;

  it('reserves the slot before confirming; refuses double booking, off-hours and the past', async () => {
    calendarId = (await api(app, ownerT).post(`${O()}/calendars`, { name: 'Site visits', timezone: 'UTC', workingHours: hours, slotMinutes: 30 })).body.data.id;
    const { leadId } = await newLead('+919833000001');
    const book = await api(app, ownerT).post(`${O()}/appointments`, { calendarId, leadId, title: 'Visit', startsAt: at('10:00') });
    expect(book.status).toBe(201);
    expect(book.body.data).toMatchObject({ status: 'confirmed', startsAt: new Date(at('10:00')).toISOString() });
    expect((await api(app, salesT).post(`${O()}/appointments`, { calendarId, title: 'Clash', startsAt: at('10:15') })).body.error.code).toBe('SLOT_UNAVAILABLE');
    expect((await api(app, ownerT).post(`${O()}/appointments`, { calendarId, title: 'Late', startsAt: at('18:00') })).body.error.code).toBe('OUTSIDE_WORKING_HOURS');
    expect((await api(app, ownerT).post(`${O()}/appointments`, { calendarId, title: 'Past', startsAt: '2020-01-01T10:00:00Z' })).body.error.code).toBe('SLOT_IN_PAST');
    const slots = (await api(app, ownerT).get(`${O()}/calendars/${calendarId}/slots?date=${day}`)).body.data as Array<{ startsAt: string }>;
    expect(slots.some((s) => s.startsAt === new Date(at('10:00')).toISOString())).toBe(false);
    expect(slots.some((s) => s.startsAt === new Date(at('11:00')).toISOString())).toBe(true);

    // Reschedule keeps history and frees the old slot.
    const moved = await api(app, ownerT).post(`${O()}/appointments/${book.body.data.id}/reschedule`, { startsAt: at('11:00') });
    expect(moved.body.data).toMatchObject({ status: 'confirmed', rescheduledFrom: book.body.data.id });
    const old = (await api(app, ownerT).get(`${O()}/appointments?leadId=${leadId}&status=canceled`)).body.data;
    expect(old[0]).toMatchObject({ id: book.body.data.id, cancelReason: 'Rescheduled' });
    expect((await api(app, ownerT).post(`${O()}/appointments`, { calendarId, title: 'Reuse', startsAt: at('10:00') })).status).toBe(201);

    const cancel = await api(app, ownerT).post(`${O()}/appointments/${moved.body.data.id}/cancel`, { reason: 'Client busy' });
    expect(cancel.body.data.status).toBe('canceled');
    expect((await api(app, ownerT).post(`${O()}/appointments/${moved.body.data.id}/status`, { status: 'completed' })).status).toBe(404);
  });
});
