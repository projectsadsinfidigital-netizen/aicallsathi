/**
 * Phase 10a: reports, support tickets (customer + VoxLead staff, internal notes),
 * Superadmin console (stats, organizations, suspension, users) and the
 * developer console (public API request log).
 */
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let sales: TestUser;
let staff: TestUser;
let ownerT: string;
let salesT: string;
let staffT: string;
let orgId: string;
const O = () => `/organizations/${orgId}`;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@plat.test' });
  sales = await createTestUser(db, { email: 'sales@plat.test' });
  staff = await createTestUser(db, { email: 'staff@voxlead.test', fullName: 'Nina Staff' });
  await db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
  [ownerT, salesT, staffT] = await Promise.all([tokenFor(owner), tokenFor(sales), tokenFor(staff)]);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Plat Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
  await addMemberViaInvitation(db, owner, orgId, sales, 'sales_agent');
});
afterAll(() => db.close());

describe('reports', () => {
  it('summarizes leads by source and stage; sales agents have no access', async () => {
    await api(app, ownerT).post(`${O()}/crm/leads`, { contact: { firstName: 'A', phone: '+919800000201' } });
    await api(app, ownerT).post(`${O()}/crm/leads`, { contact: { firstName: 'B', phone: '+919800000202' } });
    const res = await api(app, ownerT).get(`${O()}/reports?days=7`);
    expect(res.status).toBe(200);
    expect(res.body.data.days).toBe(7);
    expect(res.body.data.leads.total).toBe(2);
    expect(res.body.data.leads.byStage.reduce((n: number, s: { leads: number }) => n + s.leads, 0)).toBe(2);
    expect(res.body.data.calls).toMatchObject({ total: 0, connected: 0 });
    expect((await api(app, ownerT).get(`${O()}/reports?days=3`)).status).toBe(422);
    expect((await api(app, salesT).get(`${O()}/reports`)).status).toBe(403);
  });
});

describe('support tickets', () => {
  let ticketId: string;

  it('a customer opens a ticket; priority support comes from the plan', async () => {
    const res = await api(app, ownerT).post(`${O()}/support/tickets`, { subject: 'Calls not starting', category: 'bug', body: 'Campaign stuck at queued.' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ subject: 'Calls not starting', status: 'open', priority: 'normal', prioritySupport: true, messages: [{ authorType: 'customer', body: 'Campaign stuck at queued.' }] });
    expect(res.body.data.number).toBeGreaterThan(0);
    ticketId = res.body.data.id;
    expect((await api(app, ownerT).post(`${O()}/support/tickets`, { subject: 'x', body: 'y' })).status).toBe(422);
    expect((await api(app, ownerT).post(`${O()}/support/tickets`, { subject: 'Urgent!', priority: 'urgent', body: 'y' })).status).toBe(422);
    expect((await api(app, salesT).get(`${O()}/support/tickets`)).status).toBe(403);
  });

  it('staff reply and add internal notes; customers never see the notes', async () => {
    expect((await api(app, ownerT).get('/admin/support/tickets')).status).toBe(403);
    const inbox = (await api(app, staffT).get('/admin/support/tickets?status=open')).body.data;
    expect(inbox.map((t: { id: string }) => t.id)).toContain(ticketId);
    expect((await api(app, staffT).post(`/admin/support/tickets/${ticketId}/messages`, { body: 'Customer on trial Twilio account', internal: true })).status).toBe(201);
    expect((await api(app, staffT).post(`/admin/support/tickets/${ticketId}/messages`, { body: 'Your Twilio trial can only call verified numbers.' })).status).toBe(201);
    const mine = (await api(app, ownerT).get(`${O()}/support/tickets/${ticketId}`)).body.data;
    expect(mine.status).toBe('pending');
    expect(mine.messages).toHaveLength(2);
    expect(mine.messages[1]).toMatchObject({ authorType: 'staff', authorName: 'AI Call Sathi Support', internal: false });
    expect(JSON.stringify(mine)).not.toContain('trial Twilio account');
    expect(mine.assignedTo).toMatchObject({ name: 'AI Call Sathi Support' });
    const theirs = (await api(app, staffT).get(`/admin/support/tickets/${ticketId}`)).body.data;
    expect(theirs.messages).toHaveLength(3);
    expect(theirs.messages[1]).toMatchObject({ internal: true, authorName: 'Nina Staff' });
    expect(theirs.assignedTo).toMatchObject({ id: staff.id, name: 'Nina Staff' });
  });

  it('customer replies reopen; staff manage status; closed tickets take no replies', async () => {
    await api(app, ownerT).post(`${O()}/support/tickets/${ticketId}/messages`, { body: 'Thanks, verifying now.' });
    expect((await api(app, ownerT).get(`${O()}/support/tickets/${ticketId}`)).body.data.status).toBe('open');
    expect((await api(app, staffT).patch(`/admin/support/tickets/${ticketId}`, { assignedTo: owner.id })).body.error.code).toBe('ASSIGNEE_NOT_STAFF');
    const upd = await api(app, staffT).patch(`/admin/support/tickets/${ticketId}`, { status: 'resolved', priority: 'high' });
    expect(upd.body.data).toMatchObject({ status: 'resolved', priority: 'high' });
    expect(upd.body.data.resolvedAt).toBeTruthy();
    expect((await api(app, ownerT).post(`${O()}/support/tickets/${ticketId}/close`)).status).toBe(200);
    const closed = await api(app, ownerT).post(`${O()}/support/tickets/${ticketId}/messages`, { body: 'One more thing' });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('TICKET_CLOSED');
  });
});

describe('Superadmin console', () => {
  it('requires a Superadmin', async () => {
    for (const p of ['/admin/stats', '/admin/organizations', '/admin/users']) expect((await api(app, ownerT).get(p)).status).toBe(403);
  });

  it('shows platform stats, organizations and users without secrets', async () => {
    const stats = (await api(app, staffT).get('/admin/stats')).body.data;
    expect(stats.organizations).toMatchObject({ total: 1, active: 1, suspended: 0 });
    expect(stats.users.total).toBe(3);
    expect(stats.usageLast30Days.leads).toBe(2);
    const orgs = (await api(app, staffT).get('/admin/organizations?q=plat')).body.data;
    expect(orgs).toHaveLength(1);
    expect(orgs[0]).toMatchObject({ id: orgId, name: 'Plat Co', plan: 'Business', members: 2, leads: 2 });
    expect((await api(app, staffT).get('/admin/organizations?q=nomatch')).body.data).toHaveLength(0);
    const detail = (await api(app, staffT).get(`/admin/organizations/${orgId}`)).body.data;
    expect(detail.owner).toMatchObject({ email: 'owner@plat.test' });
    expect(detail.memberList.map((m: { role: string }) => m.role)).toEqual(['owner', 'sales_agent']);
    expect(detail.recentAudit.length).toBeGreaterThan(0);
    expect(JSON.stringify(detail)).not.toMatch(/secret|token|credential/i);
    const users = (await api(app, staffT).get('/admin/users?q=staff')).body.data;
    expect(users).toEqual([expect.objectContaining({ email: 'staff@voxlead.test', isSuperadmin: true, organizations: [] })]);
    expect((await api(app, staffT).get(`/admin/organizations/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });

  it('suspends an organization (features stop, support still works) and reactivates it', async () => {
    expect((await api(app, staffT).post(`/admin/organizations/${orgId}/suspend`, { reason: 'x' })).status).toBe(422);
    const s = await api(app, staffT).post(`/admin/organizations/${orgId}/suspend`, { reason: 'Payment dispute under review' });
    expect(s.body.data).toMatchObject({ status: 'suspended', suspendedReason: 'Payment dispute under review' });
    expect((await api(app, staffT).post(`/admin/organizations/${orgId}/suspend`, { reason: 'again please' })).status).toBe(409);
    const blocked = await api(app, ownerT).post(`${O()}/crm/leads`, { contact: { firstName: 'C', phone: '+919800000203' } });
    expect(blocked.status).toBe(403);
    expect((await api(app, ownerT).post(`${O()}/support/tickets`, { subject: 'Why are we suspended?', body: 'Please explain.' })).status).toBe(201);
    const audit = (await api(app, staffT).get(`/admin/organizations/${orgId}`)).body.data.recentAudit;
    expect(audit.find((a: { action: string }) => a.action === 'organization.suspended')).toMatchObject({ actorEmail: 'staff@voxlead.test' });
    expect((await api(app, staffT).post(`/admin/organizations/${orgId}/reactivate`)).body.data.status).toBe('active');
    expect((await api(app, staffT).post(`/admin/organizations/${orgId}/reactivate`)).status).toBe(409);
  });
});

describe('public pricing', () => {
  it('lists only active public plans with active prices, without sign-in', async () => {
    const res = await request(app).get('/api/v1/public/plans');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('max-age=300');
    const keys = res.body.data.plans.map((p: { key: string }) => p.key);
    expect(keys).toEqual(['starter', 'growth', 'business', 'enterprise']);
    expect(res.body.data.plans[0].prices.every((p: { status: string }) => p.status === 'active')).toBe(true);
    expect(res.body.data.features.length).toBeGreaterThan(0);
    // Hidden and archived plans disappear from the public page.
    const hidden = (await api(app, staffT).post('/admin/billing/plans', { key: 'secret_deal', name: 'Secret deal', isPublic: false })).body.data;
    await api(app, staffT).patch(`/admin/billing/plans/${(res.body.data.plans as Array<{ key: string; id: string }>).find((p) => p.key === 'enterprise')!.id}`, { status: 'archived' });
    const after = (await request(app).get('/api/v1/public/plans')).body.data.plans.map((p: { key: string }) => p.key);
    expect(after).toEqual(['starter', 'growth', 'business']);
    expect(hidden.key).toBe('secret_deal');
  });
});

describe('developer console', () => {
  it('logs public API requests per key, without bodies', async () => {
    const key = (await api(app, ownerT).post(`${O()}/api-keys`, { name: 'Backend', scopes: ['leads:read'] })).body.data.key as string;
    expect((await request(app).get('/api/v1/public/leads').set('Authorization', `Bearer ${key}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/public/leads?q=z@secret.test').set('Authorization', `Bearer ${key}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/public/leads/00000000-0000-4000-8000-000000000000').set('Authorization', `Bearer ${key}`)).status).toBe(404);
    await expect.poll(async () => (await api(app, ownerT).get(`${O()}/developer/api-logs`)).body.data.length).toBe(3);
    const logs = (await api(app, ownerT).get(`${O()}/developer/api-logs`)).body.data;
    expect(logs.map((l: { status: number }) => l.status).sort()).toEqual([200, 200, 404]);
    expect(logs.find((l: { status: number }) => l.status === 200)).toMatchObject({ method: 'GET', path: '/api/v1/public/leads', apiKey: { name: 'Backend' } });
    expect(JSON.stringify(logs)).not.toContain('secret.test');
    const overview = (await api(app, ownerT).get(`${O()}/developer`)).body.data;
    expect(overview).toMatchObject({ apiAccess: true, last24h: { requests: 3, errors: 1 } });
    expect(overview.publicApiBase).toMatch(/\/api\/v1\/public$/);
    expect((await api(app, salesT).get(`${O()}/developer/api-logs`)).status).toBe(403);
  });
});
