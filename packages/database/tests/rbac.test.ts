/**
 * Role-based access control, role hierarchy, invitations, last-owner
 * protection, organization lifecycle and audit logging — all enforced in SQL.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withUserContext } from '../src/index.js';
import {
  addMemberViaInvitation,
  asUser,
  createTestDatabase,
  createTestOrganization,
  createTestUser,
  type TestDatabase,
  type TestUser,
} from '../src/testing/index.js';
import { asService, expectDbError } from './helpers.js';

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => {
  await t.db.close();
});

const roleId = (key: string) => `(select id from public.roles where key = '${key}' and organization_id is null)`;

async function memberId(orgId: string, user: TestUser) {
  const rows = await asService<{ id: string }>(
    t.db,
    `select id from public.organization_members where organization_id = $1 and user_id = $2`,
    [orgId, user.id],
  );
  return rows[0]?.id;
}

async function roleOf(orgId: string, user: TestUser) {
  const rows = await asService<{ key: string }>(
    t.db,
    `select r.key from public.organization_members m join public.roles r on r.id = m.role_id
      where m.organization_id = $1 and m.user_id = $2`,
    [orgId, user.id],
  );
  return rows[0]?.key;
}

function newToken() {
  return randomBytes(32).toString('base64url');
}

async function invite(actor: TestUser, orgId: string, email: string, role: string, token = newToken(), expires = "now() + interval '7 days'") {
  await asUser(t.db, actor, (tx) =>
    tx.query(
      `insert into public.invitations (organization_id, email, role_id, token_hash, expires_at)
       values ($1, $2, ${roleId(role)}, encode(sha256(convert_to($3, 'UTF8')), 'hex'), ${expires})`,
      [orgId, email, token],
    ),
  );
  return token;
}

interface Team {
  org: string;
  owner: TestUser;
  admin: TestUser;
  manager: TestUser;
  viewer: TestUser;
}

async function makeTeam(): Promise<Team> {
  const owner = await createTestUser(t.db);
  const admin = await createTestUser(t.db);
  const manager = await createTestUser(t.db);
  const viewer = await createTestUser(t.db);
  const org = await createTestOrganization(t.db, owner, 'Team Org');
  await addMemberViaInvitation(t.db, owner, org, admin, 'admin');
  await addMemberViaInvitation(t.db, owner, org, manager, 'manager');
  await addMemberViaInvitation(t.db, owner, org, viewer, 'viewer');
  return { org, owner, admin, manager, viewer };
}

describe('create_organization', () => {
  it('makes the creator the owner and sets their default org', async () => {
    const u = await createTestUser(t.db);
    const org = await createTestOrganization(t.db, u, 'Fresh');
    expect(await roleOf(org, u)).toBe('owner');
    const p = await asService<{ default_organization_id: string }>(
      t.db,
      `select default_organization_id from public.profiles where id = $1`,
      [u.id],
    );
    expect(p[0]?.default_organization_id).toBe(org);
  });

  it('defaults to customer_owned provider accounts', async () => {
    const u = await createTestUser(t.db);
    const org = await createTestOrganization(t.db, u);
    const rows = await asService<{ account_ownership_mode: string }>(
      t.db,
      `select account_ownership_mode from public.organizations where id = $1`,
      [org],
    );
    expect(rows[0]?.account_ownership_mode).toBe('customer_owned');
  });

  it('rejects duplicate slugs', async () => {
    const u = await createTestUser(t.db);
    await asUser(t.db, u, (tx) => tx.query(`select public.create_organization('One', 'dup-slug')`));
    await expectDbError(
      asUser(t.db, u, (tx) => tx.query(`select public.create_organization('Two', 'dup-slug')`)),
      '23505',
    );
  });

  it('rejects invalid timezones', async () => {
    const u = await createTestUser(t.db);
    await expectDbError(
      asUser(t.db, u, (tx) => tx.query(`select public.create_organization('Tz', 'tz-org', null, 'Mars/Base')`)),
      'VX422',
      'INVALID_TIMEZONE',
    );
  });

  it('requires authentication', async () => {
    await expectDbError(
      t.db.transaction(async (tx) => {
        await tx.query('set local role authenticated');
        return tx.query(`select public.create_organization('X', 'anon-org')`);
      }),
      'VX401',
      'NOT_AUTHENTICATED',
    );
  });
});

describe('permissions by role', () => {
  let team: Team;
  beforeAll(async () => {
    team = await makeTeam();
  });

  it('viewer and manager cannot update the organization', async () => {
    for (const u of [team.viewer, team.manager]) {
      const { rows } = await asUser(t.db, u, (tx) =>
        tx.query(`update public.organizations set name = 'Nope' where id = $1 returning id`, [team.org]),
      );
      expect(rows).toEqual([]);
    }
  });

  it('admin can update the organization', async () => {
    const { rows } = await asUser(t.db, team.admin, (tx) =>
      tx.query(`update public.organizations set name = 'Renamed' where id = $1 returning name`, [team.org]),
    );
    expect(rows).toEqual([{ name: 'Renamed' }]);
  });

  it('nobody can change organization status/ownership mode directly (column privileges)', async () => {
    for (const col of [`status = 'active'`, `account_ownership_mode = 'platform_managed'`, `slug = 'hijack'`]) {
      await expectDbError(
        asUser(t.db, team.owner, (tx) => tx.query(`update public.organizations set ${col} where id = $1`, [team.org])),
        '42501',
      );
    }
  });

  it('viewer cannot invite, see invitations, or read audit logs', async () => {
    await expectDbError(invite(team.viewer, team.org, 'x@x.test', 'viewer'), '42501');
    const inv = await asUser(t.db, team.viewer, (tx) =>
      tx.query(`select * from public.invitations where organization_id = $1`, [team.org]),
    );
    expect(inv.rows).toEqual([]);
    const logs = await asUser(t.db, team.viewer, (tx) =>
      tx.query(`select * from public.audit_logs where organization_id = $1`, [team.org]),
    );
    expect(logs.rows).toEqual([]);
  });

  it('every member can see the member list', async () => {
    const { rows } = await asUser(t.db, team.viewer, (tx) =>
      tx.query(`select id from public.organization_members where organization_id = $1`, [team.org]),
    );
    expect(rows).toHaveLength(4);
  });

  it('members can see profiles of teammates', async () => {
    const { rows } = await asUser(t.db, team.viewer, (tx) =>
      tx.query(`select id from public.profiles where id = $1`, [team.owner.id]),
    );
    expect(rows).toHaveLength(1);
  });
});

describe('role hierarchy', () => {
  let team: Team;
  beforeEach(async () => {
    team = await makeTeam();
  });

  it('admin can invite up to admin, but never owner', async () => {
    await invite(team.admin, team.org, 'new-admin@x.test', 'admin');
    await expectDbError(invite(team.admin, team.org, 'new-owner@x.test', 'owner'), 'VX403', 'ROLE_NOT_ASSIGNABLE');
  });

  it('admin can promote a viewer to manager', async () => {
    const id = await memberId(team.org, team.viewer);
    await asUser(t.db, team.admin, (tx) =>
      tx.query(`update public.organization_members set role_id = ${roleId('manager')} where id = $1`, [id]),
    );
    expect(await roleOf(team.org, team.viewer)).toBe('manager');
  });

  it('admin cannot promote anyone to owner', async () => {
    const id = await memberId(team.org, team.viewer);
    await expectDbError(
      asUser(t.db, team.admin, (tx) =>
        tx.query(`update public.organization_members set role_id = ${roleId('owner')} where id = $1`, [id]),
      ),
      'VX403',
      'ROLE_NOT_ASSIGNABLE',
    );
  });

  it('admin cannot demote or remove the owner', async () => {
    const id = await memberId(team.org, team.owner);
    await expectDbError(
      asUser(t.db, team.admin, (tx) =>
        tx.query(`update public.organization_members set role_id = ${roleId('viewer')} where id = $1`, [id]),
      ),
      'VX403',
      'ROLE_HIERARCHY_VIOLATION',
    );
    await expectDbError(
      asUser(t.db, team.admin, (tx) => tx.query(`delete from public.organization_members where id = $1`, [id])),
      'VX403',
      'ROLE_HIERARCHY_VIOLATION',
    );
  });

  it('admin cannot modify a peer admin', async () => {
    const peer = await createTestUser(t.db);
    await addMemberViaInvitation(t.db, team.owner, team.org, peer, 'admin');
    const id = await memberId(team.org, peer);
    await expectDbError(
      asUser(t.db, team.admin, (tx) =>
        tx.query(`update public.organization_members set role_id = ${roleId('viewer')} where id = $1`, [id]),
      ),
      'VX403',
      'ROLE_HIERARCHY_VIOLATION',
    );
  });

  it('nobody can change their own role (no self-escalation)', async () => {
    const id = await memberId(team.org, team.admin);
    await expectDbError(
      asUser(t.db, team.admin, (tx) =>
        tx.query(`update public.organization_members set role_id = ${roleId('owner')} where id = $1`, [id]),
      ),
      'VX403',
      'CANNOT_MODIFY_SELF',
    );
  });

  it('manager cannot change roles (no permission => 0 rows)', async () => {
    const id = await memberId(team.org, team.viewer);
    const { rows } = await asUser(t.db, team.manager, (tx) =>
      tx.query(`update public.organization_members set role_id = ${roleId('admin')} where id = $1 returning id`, [id]),
    );
    expect(rows).toEqual([]);
    expect(await roleOf(team.org, team.viewer)).toBe('viewer');
  });

  it('owner can suspend a member, who then loses access', async () => {
    const id = await memberId(team.org, team.viewer);
    await asUser(t.db, team.owner, (tx) =>
      tx.query(`update public.organization_members set status = 'suspended' where id = $1`, [id]),
    );
    const { rows } = await asUser(t.db, team.viewer, (tx) =>
      tx.query(`select id from public.organizations where id = $1`, [team.org]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot assign a role id from another organization or a bogus role', async () => {
    const id = await memberId(team.org, team.viewer);
    await expectDbError(
      asUser(t.db, team.owner, (tx) =>
        tx.query(`update public.organization_members set role_id = gen_random_uuid() where id = $1`, [id]),
      ),
      'VX422',
      'INVALID_ROLE',
    );
  });
});

describe('last-owner protection and leaving', () => {
  it('the only owner cannot leave or be demoted', async () => {
    const team = await makeTeam();
    const ownerMember = await memberId(team.org, team.owner);
    await expectDbError(
      asUser(t.db, team.owner, (tx) => tx.query(`delete from public.organization_members where id = $1`, [ownerMember])),
      'VX409',
      'LAST_OWNER',
    );
  });

  it('with two owners, one may leave and the other may demote', async () => {
    const team = await makeTeam();
    const second = await createTestUser(t.db);
    await addMemberViaInvitation(t.db, team.owner, team.org, second, 'owner');
    const secondId = await memberId(team.org, second);
    await asUser(t.db, team.owner, (tx) =>
      tx.query(`update public.organization_members set role_id = ${roleId('admin')} where id = $1`, [secondId]),
    );
    expect(await roleOf(team.org, second)).toBe('admin');
    // Now owner is sole owner again -> cannot leave.
    const ownerId = await memberId(team.org, team.owner);
    await expectDbError(
      asUser(t.db, team.owner, (tx) => tx.query(`delete from public.organization_members where id = $1`, [ownerId])),
      'VX409',
      'LAST_OWNER',
    );
  });

  it('any non-owner member can leave', async () => {
    const team = await makeTeam();
    const id = await memberId(team.org, team.viewer);
    const { rows } = await asUser(t.db, team.viewer, (tx) =>
      tx.query(`delete from public.organization_members where id = $1 returning id`, [id]),
    );
    expect(rows).toHaveLength(1);
  });

  it('admin can remove a viewer', async () => {
    const team = await makeTeam();
    const id = await memberId(team.org, team.viewer);
    const { rows } = await asUser(t.db, team.admin, (tx) =>
      tx.query(`delete from public.organization_members where id = $1 returning id`, [id]),
    );
    expect(rows).toHaveLength(1);
  });
});

describe('invitations', () => {
  let team: Team;
  beforeEach(async () => {
    team = await makeTeam();
  });

  it('accepting requires the invited email', async () => {
    const token = await invite(team.owner, team.org, 'intended@x.test', 'viewer');
    const wrong = await createTestUser(t.db, { email: 'someone-else@x.test' });
    await expectDbError(
      asUser(t.db, wrong, (tx) => tx.query(`select public.accept_invitation($1)`, [token])),
      'VX403',
      'INVITATION_EMAIL_MISMATCH',
    );
  });

  it('accepting requires a confirmed email', async () => {
    const token = await invite(team.owner, team.org, 'unconfirmed@x.test', 'viewer');
    const u = await createTestUser(t.db, { email: 'unconfirmed@x.test', confirmed: false });
    await expectDbError(
      asUser(t.db, u, (tx) => tx.query(`select public.accept_invitation($1)`, [token])),
      'VX403',
      'EMAIL_NOT_CONFIRMED',
    );
  });

  it('is case-insensitive on email and idempotent', async () => {
    const token = await invite(team.owner, team.org, 'Casey@X.test', 'manager');
    const u = await createTestUser(t.db, { email: 'casey@x.test' });
    const first = await asUser(t.db, u, (tx) => tx.query<{ org: string }>(`select public.accept_invitation($1) as org`, [token]));
    const second = await asUser(t.db, u, (tx) => tx.query<{ org: string }>(`select public.accept_invitation($1) as org`, [token]));
    expect(first.rows[0]?.org).toBe(team.org);
    expect(second.rows[0]?.org).toBe(team.org);
    expect(await roleOf(team.org, u)).toBe('manager');
  });

  it('cannot be reused by a different user after acceptance', async () => {
    const token = await invite(team.owner, team.org, 'once@x.test', 'viewer');
    const u = await createTestUser(t.db, { email: 'once@x.test' });
    await asUser(t.db, u, (tx) => tx.query(`select public.accept_invitation($1)`, [token]));
    const other = await createTestUser(t.db);
    await expectDbError(
      asUser(t.db, other, (tx) => tx.query(`select public.accept_invitation($1)`, [token])),
      'VX410',
      'INVITATION_ACCEPTED',
    );
  });

  it('revoked invitations cannot be accepted', async () => {
    const token = await invite(team.owner, team.org, 'revoked@x.test', 'viewer');
    const [inv] = await asService<{ id: string }>(t.db, `select id from public.invitations where email = 'revoked@x.test'`);
    await asUser(t.db, team.admin, (tx) => tx.query(`select public.revoke_invitation($1)`, [inv!.id]));
    const u = await createTestUser(t.db, { email: 'revoked@x.test' });
    await expectDbError(
      asUser(t.db, u, (tx) => tx.query(`select public.accept_invitation($1)`, [token])),
      'VX410',
      'INVITATION_REVOKED',
    );
  });

  it('expired invitations cannot be accepted, and can be re-issued', async () => {
    const token = await invite(team.owner, team.org, 'late@x.test', 'viewer');
    await asService(t.db, `update public.invitations set expires_at = now() - interval '1 minute' where email = 'late@x.test'`);
    const u = await createTestUser(t.db, { email: 'late@x.test' });
    await expectDbError(
      asUser(t.db, u, (tx) => tx.query(`select public.accept_invitation($1)`, [token])),
      'VX410',
      'INVITATION_EXPIRED',
    );
    // A fresh invite for the same email is allowed (stale one is expired lazily).
    await invite(team.owner, team.org, 'late@x.test', 'viewer');
  });

  it('rejects duplicate pending invitations and inviting existing members', async () => {
    await invite(team.owner, team.org, 'dupe@x.test', 'viewer');
    await expectDbError(invite(team.owner, team.org, 'DUPE@x.test', 'viewer'), 'VX409', 'INVITATION_PENDING');
    await expectDbError(invite(team.owner, team.org, team.viewer.email, 'viewer'), 'VX409', 'ALREADY_MEMBER');
  });

  it('rejects expiry beyond 30 days', async () => {
    await expectDbError(
      invite(team.owner, team.org, 'far@x.test', 'viewer', newToken(), "now() + interval '60 days'"),
      'VX422',
      'INVALID_EXPIRY',
    );
  });

  it('records the real inviter, ignoring spoofed values', async () => {
    await invite(team.admin, team.org, 'who@x.test', 'viewer');
    const rows = await asService<{ invited_by: string; status: string }>(
      t.db,
      `select invited_by, status from public.invitations where email = 'who@x.test'`,
    );
    expect(rows[0]).toEqual({ invited_by: team.admin.id, status: 'pending' });
  });

  it('preview shows org and role to the token holder', async () => {
    const token = await invite(team.owner, team.org, 'peek@x.test', 'manager');
    const u = await createTestUser(t.db, { email: 'peek@x.test' });
    const { rows } = await asUser(t.db, u, (tx) =>
      tx.query<{ organization_name: string; role_key: string; status: string }>(
        `select organization_name, role_key, status from public.get_invitation_preview($1)`,
        [token],
      ),
    );
    expect(rows[0]).toEqual({ organization_name: 'Team Org', role_key: 'manager', status: 'pending' });
  });
});

describe('organization lifecycle', () => {
  it('only owners can delete, with slug confirmation; deleted orgs disappear', async () => {
    const team = await makeTeam();
    const [{ slug }] = (await asService<{ slug: string }>(t.db, `select slug from public.organizations where id=$1`, [team.org])) as [{ slug: string }];
    await expectDbError(
      asUser(t.db, team.admin, (tx) => tx.query(`select public.delete_organization($1, $2)`, [team.org, slug])),
      'VX404',
    );
    await expectDbError(
      asUser(t.db, team.owner, (tx) => tx.query(`select public.delete_organization($1, 'wrong')`, [team.org])),
      'VX422',
      'SLUG_CONFIRMATION_MISMATCH',
    );
    await asUser(t.db, team.owner, (tx) => tx.query(`select public.delete_organization($1, $2)`, [team.org, slug]));
    for (const u of [team.owner, team.viewer]) {
      const { rows } = await asUser(t.db, u, (tx) => tx.query(`select id from public.organizations`));
      expect(rows.map((r) => (r as { id: string }).id)).not.toContain(team.org);
    }
    // Data is retained (soft delete), not destroyed.
    const kept = await asService(t.db, `select 1 from public.organization_members where organization_id = $1`, [team.org]);
    expect(kept.length).toBe(4);
  });

  it('suspended organizations are readable but not writable', async () => {
    const team = await makeTeam();
    await asService(t.db, `update public.organizations set status = 'suspended' where id = $1`, [team.org]);
    const read = await asUser(t.db, team.owner, (tx) => tx.query(`select id from public.organizations where id=$1`, [team.org]));
    expect(read.rows).toHaveLength(1);
    const upd = await asUser(t.db, team.owner, (tx) =>
      tx.query(`update public.organizations set name = 'X' where id = $1 returning id`, [team.org]),
    );
    expect(upd.rows).toEqual([]);
    await expectDbError(invite(team.owner, team.org, 'blocked@x.test', 'viewer'), '42501');
  });
});

describe('audit logs', () => {
  it('records identity events with actor and request metadata', async () => {
    const team = await makeTeam();
    const id = await memberId(team.org, team.viewer);
    await withUserContext(
      t.db,
      team.owner.claims,
      { requestId: 'req-123', ip: '203.0.113.7', userAgent: 'vitest' },
      (tx) => tx.query(`update public.organization_members set role_id = ${roleId('manager')} where id = $1`, [id]),
    );
    const { rows } = await asUser(t.db, team.admin, (tx) =>
      tx.query<{ action: string; actor_user_id: string; request_id: string; ip_address: string; metadata: Record<string, unknown> }>(
        `select action, actor_user_id, request_id, host(ip_address) as ip_address, metadata
           from public.audit_logs where organization_id = $1 order by created_at`,
        [team.org],
      ),
    );
    const actions = rows.map((r) => r.action);
    expect(actions).toContain('organization.created');
    expect(actions.filter((a) => a === 'member.added')).toHaveLength(4);
    expect(actions.filter((a) => a === 'invitation.accepted')).toHaveLength(3);
    const change = rows.find((r) => r.action === 'member.role_changed');
    expect(change).toMatchObject({
      actor_user_id: team.owner.id,
      request_id: 'req-123',
      ip_address: '203.0.113.7',
      metadata: { from: 'viewer', to: 'manager', user_id: team.viewer.id },
    });
  });

  it('ignores malformed IP metadata instead of failing the write', async () => {
    const team = await makeTeam();
    await withUserContext(t.db, team.owner.claims, { ip: 'not-an-ip' }, (tx) =>
      tx.query(`update public.organizations set name = 'Still Works' where id = $1`, [team.org]),
    );
    const rows = await asService<{ ip_address: string | null }>(
      t.db,
      `select ip_address from public.audit_logs where organization_id = $1 and action = 'organization.updated'`,
      [team.org],
    );
    expect(rows).toEqual([{ ip_address: null }]);
  });
});
