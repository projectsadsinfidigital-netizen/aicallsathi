/**
 * Tenant isolation through the HTTP API: a user of Organization A must not be
 * able to read, modify or delete anything in Organization B — including via
 * IDOR (using their own org id with another tenant's member/invitation ids).
 */
import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let userA: TestUser;
let userB: TestUser;
let memberOfB: TestUser;
let tokenA: string;
let orgA: string;
let orgB: string;
let orgBSlug: string;
let memberIdInB: string;
let invitationIdInB: string;

async function snapshotB() {
  const [org, members, invitations] = await Promise.all([
    db.query(`select name, status from public.organizations where id = $1`, [orgB]),
    db.query(`select id, role_id, status from public.organization_members where organization_id = $1 order by id`, [orgB]),
    db.query(`select id, status from public.invitations where organization_id = $1 order by id`, [orgB]),
  ]);
  return JSON.stringify([org.rows, members.rows, invitations.rows]);
}

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  userA = await createTestUser(db, { email: 'a@tenant-a.test' });
  userB = await createTestUser(db, { email: 'b@tenant-b.test' });
  memberOfB = await createTestUser(db, { email: 'm@tenant-b.test' });
  tokenA = await tokenFor(userA);
  const tokenB = await tokenFor(userB);

  orgA = (await api(app, tokenA).post('/organizations', { name: 'Tenant A' })).body.data.organization.id;
  const b = (await api(app, tokenB).post('/organizations', { name: 'Tenant B' })).body.data.organization;
  orgB = b.id;
  orgBSlug = b.slug;
  await activateTestSubscription(db, orgA);
  await activateTestSubscription(db, orgB);
  await addMemberViaInvitation(db, userB, orgB, memberOfB, 'viewer');
  invitationIdInB = (
    await api(app, tokenB).post(`/organizations/${orgB}/invitations`, { email: 'pending@tenant-b.test', role: 'viewer' })
  ).body.data.id;
  const members = await api(app, tokenB).get(`/organizations/${orgB}/members`);
  memberIdInB = members.body.data.find((m: { userId: string }) => m.userId === memberOfB.id).id;
});
afterAll(() => db.close());

describe('A cannot reach any Organization B endpoint', () => {
  const cases: Array<[string, () => ReturnType<ReturnType<typeof api>['get']>]> = [
    ['GET org', () => api(app, tokenA).get(`/organizations/${orgB}`)],
    ['PATCH org', () => api(app, tokenA).patch(`/organizations/${orgB}`, { name: 'pwned' })],
    ['DELETE org', () => api(app, tokenA).delete(`/organizations/${orgB}`, { confirmSlug: orgBSlug })],
    ['POST leave', () => api(app, tokenA).post(`/organizations/${orgB}/leave`)],
    ['GET members', () => api(app, tokenA).get(`/organizations/${orgB}/members`)],
    ['PATCH member', () => api(app, tokenA).patch(`/organizations/${orgB}/members/${memberIdInB}`, { role: 'owner' })],
    ['DELETE member', () => api(app, tokenA).delete(`/organizations/${orgB}/members/${memberIdInB}`)],
    ['GET invitations', () => api(app, tokenA).get(`/organizations/${orgB}/invitations`)],
    ['POST invitation', () => api(app, tokenA).post(`/organizations/${orgB}/invitations`, { email: 'x@evil.test', role: 'owner' })],
    ['DELETE invitation', () => api(app, tokenA).delete(`/organizations/${orgB}/invitations/${invitationIdInB}`)],
    ['GET audit logs', () => api(app, tokenA).get(`/organizations/${orgB}/audit-logs`)],
  ];

  it.each(cases)('%s -> 404 ORGANIZATION_NOT_FOUND, data unchanged', async (_name, call) => {
    const before = await snapshotB();
    const res = await call();
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ORGANIZATION_NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain('Tenant B');
    expect(await snapshotB()).toBe(before);
  });
});

describe('IDOR: own org id + foreign resource ids', () => {
  it('cannot change a member of B through org A', async () => {
    const before = await snapshotB();
    const res = await api(app, tokenA).patch(`/organizations/${orgA}/members/${memberIdInB}`, { role: 'admin' });
    expect(res.status).toBe(404);
    expect(await snapshotB()).toBe(before);
  });

  it('cannot remove a member of B through org A', async () => {
    const before = await snapshotB();
    const res = await api(app, tokenA).delete(`/organizations/${orgA}/members/${memberIdInB}`);
    expect(res.status).toBe(404);
    expect(await snapshotB()).toBe(before);
  });

  it('cannot revoke an invitation of B through org A', async () => {
    const before = await snapshotB();
    const res = await api(app, tokenA).delete(`/organizations/${orgA}/invitations/${invitationIdInB}`);
    expect(res.status).toBe(404);
    expect(await snapshotB()).toBe(before);
  });

  it('cannot set org B as default organization', async () => {
    const res = await api(app, tokenA).patch('/me', { defaultOrganizationId: orgB });
    expect(res.status).toBe(403);
  });
});

describe('listings only include own tenant data', () => {
  it('organizations list', async () => {
    const res = await api(app, tokenA).get('/organizations');
    expect(res.body.data.map((m: { organization: { id: string } }) => m.organization.id)).toEqual([orgA]);
  });

  it('members/invitations/audit of A contain nothing from B', async () => {
    const body = JSON.stringify([
      (await api(app, tokenA).get(`/organizations/${orgA}/members`)).body,
      (await api(app, tokenA).get(`/organizations/${orgA}/invitations?status=all`)).body,
      (await api(app, tokenA).get(`/organizations/${orgA}/audit-logs?limit=100`)).body,
    ]);
    for (const needle of [orgB, userB.id, memberOfB.id, 'tenant-b.test', invitationIdInB]) {
      expect(body).not.toContain(needle);
    }
  });
});
