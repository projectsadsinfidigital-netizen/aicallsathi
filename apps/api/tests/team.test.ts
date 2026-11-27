import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let admin: TestUser;
let viewer: TestUser;
let orgId: string;
let ownerToken: string;
let adminToken: string;
let viewerToken: string;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@team.test', fullName: 'Olivia Owner' });
  admin = await createTestUser(db, { email: 'admin@team.test', fullName: 'Adam Admin' });
  viewer = await createTestUser(db, { email: 'viewer@team.test', fullName: 'Vera Viewer' });
  ownerToken = await tokenFor(owner);
  adminToken = await tokenFor(admin);
  viewerToken = await tokenFor(viewer);
  const res = await api(app, ownerToken).post('/organizations', { name: 'Team Co' });
  orgId = res.body.data.organization.id;
  await activateTestSubscription(db, orgId);
  await addMemberViaInvitation(db, owner, orgId, admin, 'admin');
  await addMemberViaInvitation(db, owner, orgId, viewer, 'viewer');
});
afterAll(() => db.close());

function tokenFromUrl(url: string) {
  return new URL(url).searchParams.get('token')!;
}

async function memberIdOf(user: TestUser) {
  const res = await api(app, ownerToken).get(`/organizations/${orgId}/members`);
  return (res.body.data as Array<{ id: string; userId: string }>).find((m) => m.userId === user.id)!.id;
}

describe('members', () => {
  it('lists members ordered by role', async () => {
    const res = await api(app, viewerToken).get(`/organizations/${orgId}/members`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((m: { role: string }) => m.role)).toEqual(['owner', 'admin', 'viewer']);
    expect(res.body.data[0]).toMatchObject({ email: 'owner@team.test', fullName: 'Olivia Owner', status: 'active' });
  });

  it('admin can change a viewer role', async () => {
    const id = await memberIdOf(viewer);
    const res = await api(app, adminToken).patch(`/organizations/${orgId}/members/${id}`, { role: 'manager' });
    expect(res.status).toBe(200);
    expect(res.body.data.role).toBe('manager');
    await api(app, adminToken).patch(`/organizations/${orgId}/members/${id}`, { role: 'viewer' });
  });

  it('nobody can change their own role', async () => {
    const id = await memberIdOf(admin);
    const res = await api(app, adminToken).patch(`/organizations/${orgId}/members/${id}`, { role: 'owner' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CANNOT_MODIFY_SELF');
  });

  it('admin cannot touch the owner', async () => {
    const id = await memberIdOf(owner);
    const res = await api(app, adminToken).patch(`/organizations/${orgId}/members/${id}`, { role: 'viewer' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ROLE_HIERARCHY_VIOLATION');
  });

  it('viewer cannot change roles', async () => {
    const id = await memberIdOf(admin);
    const res = await api(app, viewerToken).patch(`/organizations/${orgId}/members/${id}`, { role: 'viewer' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MISSING_PERMISSION');
  });

  it('rejects unknown roles', async () => {
    const id = await memberIdOf(viewer);
    const res = await api(app, ownerToken).patch(`/organizations/${orgId}/members/${id}`, { role: 'superadmin' });
    expect(res.status).toBe(422);
  });

  it('returns 404 for unknown member ids', async () => {
    const res = await api(app, ownerToken).patch(
      `/organizations/${orgId}/members/00000000-0000-4000-8000-000000000000`,
      { role: 'viewer' },
    );
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('MEMBER_NOT_FOUND');
  });

  it('admin can remove a member', async () => {
    const temp = await createTestUser(db);
    await addMemberViaInvitation(db, owner, orgId, temp, 'sales_agent');
    const id = await memberIdOf(temp);
    expect((await api(app, adminToken).delete(`/organizations/${orgId}/members/${id}`)).status).toBe(204);
    const list = await api(app, ownerToken).get(`/organizations/${orgId}/members`);
    expect(list.body.data.map((m: { userId: string }) => m.userId)).not.toContain(temp.id);
  });
});

describe('invitation flow', () => {
  it('invite -> preview -> accept -> member', async () => {
    const invitee = await createTestUser(db, { email: 'new.hire@team.test' });
    const inviteeToken = await tokenFor(invitee);

    const created = await api(app, adminToken).post(`/organizations/${orgId}/invitations`, {
      email: 'New.Hire@Team.test',
      role: 'sales_agent',
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ email: 'new.hire@team.test', role: 'sales_agent', status: 'pending' });
    expect(created.body.data.acceptUrl).toMatch(/^http:\/\/app\.test\/invitations\/accept\?token=[A-Za-z0-9_-]{43}$/);
    const token = tokenFromUrl(created.body.data.acceptUrl);

    const pending = await api(app, adminToken).get(`/organizations/${orgId}/invitations`);
    expect(pending.body.data.map((i: { email: string }) => i.email)).toContain('new.hire@team.test');
    expect(JSON.stringify(pending.body)).not.toContain(token);

    const preview = await api(app, inviteeToken).get(`/invitations/preview?token=${token}`);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ organizationName: 'Team Co', role: 'sales_agent', status: 'pending' });

    const accepted = await api(app, inviteeToken).post('/invitations/accept', { token });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({ role: 'sales_agent', organization: { id: orgId } });

    const again = await api(app, inviteeToken).post('/invitations/accept', { token });
    expect(again.status).toBe(200);

    const members = await api(app, ownerToken).get(`/organizations/${orgId}/members`);
    expect(members.body.data.map((m: { userId: string }) => m.userId)).toContain(invitee.id);
  });

  it('rejects acceptance by a different account', async () => {
    const created = await api(app, ownerToken).post(`/organizations/${orgId}/invitations`, {
      email: 'intended@team.test',
      role: 'viewer',
    });
    const stranger = await createTestUser(db, { email: 'stranger@else.test' });
    const res = await api(app, await tokenFor(stranger)).post('/invitations/accept', {
      token: tokenFromUrl(created.body.data.acceptUrl),
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('INVITATION_EMAIL_MISMATCH');
  });

  it('handles bad and unknown tokens', async () => {
    const res1 = await api(app, viewerToken).post('/invitations/accept', { token: "' or 1=1 --" });
    expect(res1.status).toBe(422);
    const res2 = await api(app, viewerToken).post('/invitations/accept', { token: 'A'.repeat(43) });
    expect(res2.status).toBe(404);
    expect(res2.body.error.code).toBe('INVITATION_NOT_FOUND');
  });

  it('admin cannot invite an owner; duplicates and existing members are rejected', async () => {
    const owner2 = await api(app, adminToken).post(`/organizations/${orgId}/invitations`, { email: 'boss@x.test', role: 'owner' });
    expect(owner2.status).toBe(403);
    expect(owner2.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');

    await api(app, adminToken).post(`/organizations/${orgId}/invitations`, { email: 'twice@x.test', role: 'viewer' });
    const dup = await api(app, adminToken).post(`/organizations/${orgId}/invitations`, { email: 'twice@x.test', role: 'viewer' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('INVITATION_PENDING');

    const member = await api(app, adminToken).post(`/organizations/${orgId}/invitations`, { email: viewer.email, role: 'viewer' });
    expect(member.status).toBe(409);
    expect(member.body.error.code).toBe('ALREADY_MEMBER');
  });

  it('viewer cannot invite or list invitations', async () => {
    expect((await api(app, viewerToken).post(`/organizations/${orgId}/invitations`, { email: 'v@x.test', role: 'viewer' })).status).toBe(403);
    expect((await api(app, viewerToken).get(`/organizations/${orgId}/invitations`)).status).toBe(403);
  });

  it('revokes invitations; revoked links stop working', async () => {
    const created = await api(app, ownerToken).post(`/organizations/${orgId}/invitations`, { email: 'revoke-me@x.test', role: 'viewer' });
    const id = created.body.data.id;
    expect((await api(app, ownerToken).delete(`/organizations/${orgId}/invitations/${id}`)).status).toBe(204);
    const again = await api(app, ownerToken).delete(`/organizations/${orgId}/invitations/${id}`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVITATION_NOT_PENDING');

    const u = await createTestUser(db, { email: 'revoke-me@x.test' });
    const res = await api(app, await tokenFor(u)).post('/invitations/accept', { token: tokenFromUrl(created.body.data.acceptUrl) });
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('INVITATION_REVOKED');

    const revoked = await api(app, ownerToken).get(`/organizations/${orgId}/invitations?status=revoked`);
    expect(revoked.body.data.map((i: { id: string }) => i.id)).toContain(id);
  });
});

describe('audit log API', () => {
  it('records the request id of the change and paginates without gaps or duplicates', async () => {
    const id = await memberIdOf(viewer);
    await api(app, ownerToken)
      .patch(`/organizations/${orgId}/members/${id}`, { role: 'manager' })
      .set('X-Request-Id', 'req-audit-0001');

    const first = await api(app, adminToken).get(`/organizations/${orgId}/audit-logs?limit=100`);
    expect(first.status).toBe(200);
    const all = first.body.data.items as Array<{ id: string; action: string; requestId: string; actorEmail: string }>;
    const change = all.find((e) => e.requestId === 'req-audit-0001');
    expect(change).toMatchObject({ action: 'member.role_changed', actorEmail: 'owner@team.test' });

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const qs: string = cursor ? `&cursor=${cursor}` : '';
      const page = await api(app, adminToken).get(`/organizations/${orgId}/audit-logs?limit=3${qs}`);
      expect(page.status).toBe(200);
      seen.push(...page.body.data.items.map((e: { id: string }) => e.id));
      cursor = page.body.data.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.map((e) => e.id));
  });

  it('viewers cannot read the audit log', async () => {
    const res = await api(app, viewerToken).get(`/organizations/${orgId}/audit-logs`);
    expect(res.status).toBe(403);
  });

  it('rejects tampered cursors', async () => {
    const res = await api(app, adminToken).get(`/organizations/${orgId}/audit-logs?cursor=garbage`);
    expect(res.status).toBe(422);
  });
});
