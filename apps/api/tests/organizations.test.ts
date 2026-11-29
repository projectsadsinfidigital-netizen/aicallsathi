import type { Database } from '@voxlead/database';
import { activateTestSubscription, addMemberViaInvitation, createTestUser, type TestUser } from '@voxlead/database/testing';
import { slugSchema } from '@voxlead/validation';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let viewer: TestUser;
let ownerToken: string;
let viewerToken: string;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@org.test' });
  viewer = await createTestUser(db, { email: 'viewer@org.test' });
  ownerToken = await tokenFor(owner);
  viewerToken = await tokenFor(viewer);
});
afterAll(() => db.close());

async function createOrg(name = 'Acme Realty', extra: object = {}) {
  const res = await api(app, ownerToken).post('/organizations', { name, ...extra });
  expect(res.status).toBe(201);
  await activateTestSubscription(db, res.body.data.organization.id);
  return res.body.data as { organization: { id: string; slug: string; name: string }; role: string; permissions: string[] };
}

describe('create organization', () => {
  it('creates an org with an auto-generated slug and makes the caller owner', async () => {
    const m = await createOrg('Acme Realty', { countryCode: 'in', defaultTimezone: 'Asia/Kolkata' });
    expect(m.role).toBe('owner');
    expect(m.permissions).toContain('org.delete');
    expect(m.organization).toMatchObject({
      name: 'Acme Realty',
      countryCode: 'IN',
      defaultTimezone: 'Asia/Kolkata',
      status: 'active',
      accountOwnershipMode: 'customer_owned',
    });
    expect(m.organization.slug).toMatch(/^acme-realty-[a-z0-9]{6}$/);
    expect(slugSchema.safeParse(m.organization.slug).success).toBe(true);
  });

  it('accepts a custom slug and rejects duplicates with 409', async () => {
    await createOrg('Custom', { slug: 'custom-slug' });
    const res = await api(app, ownerToken).post('/organizations', { name: 'Again', slug: 'custom-slug' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLUG_TAKEN');
  });

  it('validates input', async () => {
    const res = await api(app, ownerToken).post('/organizations', { name: 'x' });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].path).toBe('name');
  });

  it('sets the first org as the default organization', async () => {
    const fresh = await createTestUser(db);
    const t = await tokenFor(fresh);
    const created = await api(app, t).post('/organizations', { name: 'First Org' });
    const me = await api(app, t).get('/me');
    expect(me.body.data.profile.defaultOrganizationId).toBe(created.body.data.organization.id);
    expect(me.body.data.memberships).toHaveLength(1);
  });
});

describe('read & update organization', () => {
  let orgId: string;
  beforeAll(async () => {
    orgId = (await createOrg('Readable')).organization.id;
    await addMemberViaInvitation(db, owner, orgId, viewer, 'viewer');
  });

  it('lists my organizations', async () => {
    const res = await api(app, viewerToken).get('/organizations');
    expect(res.status).toBe(200);
    expect(res.body.data.map((m: { organization: { id: string } }) => m.organization.id)).toEqual([orgId]);
    expect(res.body.data[0].role).toBe('viewer');
  });

  it('gets one organization with my permissions', async () => {
    const res = await api(app, viewerToken).get(`/organizations/${orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.permissions).toEqual(['agents.read', 'calls.read', 'leads.read', 'leads.view_all', 'members.read', 'org.read', 'reports.read']);
  });

  it('treats malformed ids as not found', async () => {
    const res = await api(app, ownerToken).get(`/organizations/not-a-uuid`);
    expect(res.status).toBe(404);
  });

  it('owner can update settings', async () => {
    const res = await api(app, ownerToken).patch(`/organizations/${orgId}`, { name: 'Renamed Org', countryCode: 'GB' });
    expect(res.status).toBe(200);
    expect(res.body.data.organization).toMatchObject({ name: 'Renamed Org', countryCode: 'GB' });
  });

  it('viewer cannot update settings', async () => {
    const res = await api(app, viewerToken).patch(`/organizations/${orgId}`, { name: 'Viewer Was Here' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MISSING_PERMISSION');
  });

  it('cannot change status or ownership mode via the API', async () => {
    const res = await api(app, ownerToken).patch(`/organizations/${orgId}`, {
      name: 'Still Active',
      status: 'deleted',
      accountOwnershipMode: 'platform_managed',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.organization).toMatchObject({ status: 'active', accountOwnershipMode: 'customer_owned' });
  });
});

describe('suspended organizations', () => {
  it('are readable but reject writes', async () => {
    const { organization } = await createOrg('Suspended Co');
    await db.query(`update public.organizations set status = 'suspended' where id = $1`, [organization.id]);
    const read = await api(app, ownerToken).get(`/organizations/${organization.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.organization.status).toBe('suspended');
    const write = await api(app, ownerToken).patch(`/organizations/${organization.id}`, { name: 'Nope' });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('ORGANIZATION_SUSPENDED');
  });
});

describe('leave and delete', () => {
  it('the last owner cannot leave', async () => {
    const { organization } = await createOrg('Sole Owner');
    const res = await api(app, ownerToken).post(`/organizations/${organization.id}/leave`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_OWNER');
  });

  it('a member can leave', async () => {
    const { organization } = await createOrg('Leavable');
    const leaver = await createTestUser(db);
    await addMemberViaInvitation(db, owner, organization.id, leaver, 'manager');
    const t = await tokenFor(leaver);
    expect((await api(app, t).post(`/organizations/${organization.id}/leave`)).status).toBe(204);
    expect((await api(app, t).get(`/organizations/${organization.id}`)).status).toBe(404);
  });

  it('delete requires the slug and owner role, then the org disappears', async () => {
    const { organization } = await createOrg('Doomed');
    const admin = await createTestUser(db);
    await addMemberViaInvitation(db, owner, organization.id, admin, 'admin');

    const asAdmin = await api(app, await tokenFor(admin)).delete(`/organizations/${organization.id}`, {
      confirmSlug: organization.slug,
    });
    expect(asAdmin.status).toBe(403);

    const wrong = await api(app, ownerToken).delete(`/organizations/${organization.id}`, { confirmSlug: 'nope' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('SLUG_CONFIRMATION_MISMATCH');

    const ok = await api(app, ownerToken).delete(`/organizations/${organization.id}`, { confirmSlug: organization.slug });
    expect(ok.status).toBe(204);
    expect((await api(app, ownerToken).get(`/organizations/${organization.id}`)).status).toBe(404);
    const list = await api(app, ownerToken).get('/organizations');
    expect(list.body.data.map((m: { organization: { id: string } }) => m.organization.id)).not.toContain(organization.id);
  });

  it('rejects pointing the default org at an org you do not belong to', async () => {
    const { organization } = await createOrg('Not Yours');
    const outsider = await createTestUser(db);
    const res = await api(app, await tokenFor(outsider)).patch('/me', { defaultOrganizationId: organization.id });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_A_MEMBER');
  });
});
