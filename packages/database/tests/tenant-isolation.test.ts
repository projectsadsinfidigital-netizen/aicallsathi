/**
 * Tenant isolation: Organization A must not be able to read, modify or delete
 * Organization B's data — enforced by Postgres RLS itself (no API involved).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let ownerA: TestUser;
let ownerB: TestUser;
let memberB: TestUser;
let orgA: string;
let orgB: string;
let memberBId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  ownerA = await createTestUser(t.db, { email: 'owner-a@a.test' });
  ownerB = await createTestUser(t.db, { email: 'owner-b@b.test' });
  memberB = await createTestUser(t.db, { email: 'member-b@b.test' });
  orgA = await createTestOrganization(t.db, ownerA, 'Org A');
  orgB = await createTestOrganization(t.db, ownerB, 'Org B');
  await addMemberViaInvitation(t.db, ownerB, orgB, memberB, 'viewer');
  // A pending invitation in org B (to test invitation visibility).
  await asUser(t.db, ownerB, (tx) =>
    tx.query(
      `insert into public.invitations (organization_id, email, role_id, token_hash)
       values ($1, 'pending@b.test', (select id from public.roles where key='viewer' and organization_id is null), repeat('b', 64))`,
      [orgB],
    ),
  );
  memberBId = (
    await asService<{ id: string }>(
      t.db,
      `select id from public.organization_members where organization_id = $1 and user_id = $2`,
      [orgB, memberB.id],
    )
  )[0]!.id;
});

afterAll(async () => {
  await t.db.close();
});

describe('Organization A cannot READ Organization B data', () => {
  it('lists only its own organizations', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) => tx.query<{ id: string }>(`select id from public.organizations`));
    expect(rows.map((r) => r.id)).toEqual([orgA]);
  });

  it('cannot fetch organization B by id', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`select * from public.organizations where id = $1`, [orgB]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot see members of organization B', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`select * from public.organization_members where organization_id = $1`, [orgB]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot see invitations of organization B', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`select * from public.invitations where organization_id = $1`, [orgB]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot read audit logs of organization B', async () => {
    const all = await asService(t.db, `select 1 from public.audit_logs where organization_id = $1`, [orgB]);
    expect(all.length).toBeGreaterThan(0);
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`select * from public.audit_logs where organization_id = $1`, [orgB]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot see profiles of users who share no organization', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`select id from public.profiles where id in ($1, $2)`, [ownerB.id, memberB.id]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot preview organization B invitations without the token', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`select * from public.get_invitation_preview($1)`, ['guess']),
    );
    expect(rows).toEqual([]);
  });
});

describe('Organization A cannot MODIFY Organization B data', () => {
  it('cannot update organization B (0 rows affected, data unchanged)', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`update public.organizations set name = 'pwned' where id = $1 returning id`, [orgB]),
    );
    expect(rows).toEqual([]);
    const after = await asService<{ name: string }>(t.db, `select name from public.organizations where id = $1`, [orgB]);
    expect(after[0]?.name).toBe('Org B');
  });

  it('cannot change roles of organization B members', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(
        `update public.organization_members
            set role_id = (select id from public.roles where key = 'owner' and organization_id is null)
          where id = $1 returning id`,
        [memberBId],
      ),
    );
    expect(rows).toEqual([]);
    const after = await asService<{ key: string }>(
      t.db,
      `select r.key from public.organization_members m join public.roles r on r.id = m.role_id where m.id = $1`,
      [memberBId],
    );
    expect(after[0]?.key).toBe('viewer');
  });

  it('cannot invite people into organization B', async () => {
    await expectDbError(
      asUser(t.db, ownerA, (tx) =>
        tx.query(
          `insert into public.invitations (organization_id, email, role_id, token_hash)
           values ($1, 'attacker@a.test', (select id from public.roles where key='owner' and organization_id is null), repeat('c', 64))`,
          [orgB],
        ),
      ),
      '42501',
    );
  });

  it('cannot add itself to organization B directly', async () => {
    await expectDbError(
      asUser(t.db, ownerA, (tx) =>
        tx.query(
          `insert into public.organization_members (organization_id, user_id, role_id)
           values ($1, $2, (select id from public.roles where key='owner' and organization_id is null))`,
          [orgB, ownerA.id],
        ),
      ),
      '42501',
    );
  });

  it('cannot revoke organization B invitations', async () => {
    const [inv] = await asService<{ id: string }>(
      t.db,
      `select id from public.invitations where organization_id = $1 and status = 'pending'`,
      [orgB],
    );
    await expectDbError(
      asUser(t.db, ownerA, (tx) => tx.query(`select public.revoke_invitation($1)`, [inv!.id])),
      'VX404',
      'INVITATION_NOT_FOUND',
    );
  });

  it('cannot point its default organization at organization B', async () => {
    await expectDbError(
      asUser(t.db, ownerA, (tx) =>
        tx.query(`update public.profiles set default_organization_id = $1 where id = $2`, [orgB, ownerA.id]),
      ),
      'VX403',
      'NOT_A_MEMBER',
    );
  });

  it('cannot modify another user profile', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`update public.profiles set full_name = 'pwned' where id = $1 returning id`, [ownerB.id]),
    );
    expect(rows).toEqual([]);
  });

  it('cannot tamper with audit logs (even its own)', async () => {
    await expectDbError(
      asUser(t.db, ownerA, (tx) => tx.query(`update public.audit_logs set action = 'x.y'`)),
      '42501',
    );
    await expectDbError(asUser(t.db, ownerA, (tx) => tx.query(`delete from public.audit_logs`)), '42501');
    await expectDbError(
      asUser(t.db, ownerA, (tx) =>
        tx.query(
          `insert into public.audit_logs (organization_id, actor_type, action, entity_type) values ($1, 'user', 'fake.event', 'x')`,
          [orgA],
        ),
      ),
      '42501',
    );
  });
});

describe('Organization A cannot DELETE Organization B data', () => {
  it('cannot delete organization B', async () => {
    const slug = (await asService<{ slug: string }>(t.db, `select slug from public.organizations where id=$1`, [orgB]))[0]!.slug;
    await expectDbError(
      asUser(t.db, ownerA, (tx) => tx.query(`select public.delete_organization($1, $2)`, [orgB, slug])),
      'VX404',
      'ORGANIZATION_NOT_FOUND',
    );
    const after = await asService<{ status: string }>(t.db, `select status from public.organizations where id=$1`, [orgB]);
    expect(after[0]?.status).toBe('active');
  });

  it('cannot hard-delete organizations at all', async () => {
    await expectDbError(
      asUser(t.db, ownerA, (tx) => tx.query(`delete from public.organizations where id = $1`, [orgA])),
      '42501',
    );
  });

  it('cannot remove organization B members', async () => {
    const { rows } = await asUser(t.db, ownerA, (tx) =>
      tx.query(`delete from public.organization_members where id = $1 returning id`, [memberBId]),
    );
    expect(rows).toEqual([]);
    const after = await asService(t.db, `select 1 from public.organization_members where id = $1`, [memberBId]);
    expect(after).toHaveLength(1);
  });
});

describe('anonymous access', () => {
  it('anon cannot read any table', async () => {
    for (const table of ['organizations', 'organization_members', 'profiles', 'invitations', 'audit_logs', 'roles']) {
      await expectDbError(
        t.db.transaction(async (tx) => {
          await tx.query('set local role anon');
          return tx.query(`select * from public.${table}`);
        }),
        '42501',
      );
    }
  });

  it('authenticated role without a user id sees nothing', async () => {
    const { rows } = await withUserContext(
      t.db,
      { sub: '00000000-0000-0000-0000-000000000000', role: 'authenticated' },
      {},
      (tx) => tx.query(`select * from public.organizations`),
    );
    expect(rows).toEqual([]);
  });
});
