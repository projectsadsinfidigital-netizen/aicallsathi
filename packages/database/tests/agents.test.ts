/** Phase 4 rules enforced by Postgres for AI agents. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let owner: TestUser;
let manager: TestUser;
let outsider: TestUser;
let org: string;
let agentId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  owner = await createTestUser(t.db);
  manager = await createTestUser(t.db);
  outsider = await createTestUser(t.db);
  org = await createTestOrganization(t.db, owner, 'Agents Co');
  await createTestOrganization(t.db, outsider, 'Other Co');
  await addMemberViaInvitation(t.db, owner, org, manager, 'manager');
  const { rows } = await asUser(t.db, manager, (tx) =>
    tx.query<{ id: string }>(`insert into public.agents (organization_id, name, draft_config) values ($1, 'Bot', '{"greeting":"Hi"}') returning id`, [org]),
  );
  agentId = rows[0]!.id;
});
afterAll(() => t.pglite.close());

describe('agents', () => {
  it('only publish_agent_version can publish; managers lack agents.publish', async () => {
    await expectDbError(asUser(t.db, manager, (tx) => tx.query(`select public.publish_agent_version($1, '{}'::jsonb, null)`, [agentId])), 'VX404');
    const v = await asUser(t.db, owner, (tx) => tx.query<{ id: string }>(`select public.publish_agent_version($1, '{"greeting":"Hi"}'::jsonb, 'v1') as id`, [agentId]));
    expect(v.rows[0]!.id).toBeTruthy();
    const [a] = await asService<{ status: string }>(t.db, `select status from public.agents where id = $1`, [agentId]);
    expect(a?.status).toBe('published');
  });

  it('versions are immutable and users cannot point an agent at a version themselves', async () => {
    await expectDbError(asUser(t.db, owner, (tx) => tx.query(`update public.agent_versions set config = '{}'`)), '42501');
    await expectDbError(
      asUser(t.db, owner, (tx) => tx.query(`insert into public.agent_versions (organization_id, agent_id, version, config) values ($1, $2, 9, '{}')`, [org, agentId])),
      '42501',
    );
    const draft = await asUser(t.db, owner, (tx) => tx.query<{ id: string }>(`insert into public.agents (organization_id, name) values ($1, 'Draft') returning id`, [org]));
    await expectDbError(
      asUser(t.db, owner, (tx) => tx.query(`update public.agents set status = 'published' where id = $1`, [draft.rows[0]!.id])),
      'VX422',
      'IMMUTABLE_FIELD',
    );
  });

  it('other tenants see nothing', async () => {
    for (const table of ['agents', 'agent_versions', 'agent_knowledge_documents', 'agent_test_runs']) {
      const { rows } = await asUser(t.db, outsider, (tx) => tx.query(`select 1 from public.${table} where organization_id = $1`, [org]));
      expect(rows, table).toHaveLength(0);
    }
  });

  it('enforces the plan agent limit (Starter: 1)', async () => {
    const user = await createTestUser(t.db);
    const starter = await createTestOrganization(t.db, user, 'Starter', { plan: 'starter' });
    await asUser(t.db, user, (tx) => tx.query(`insert into public.agents (organization_id, name) values ($1, 'One')`, [starter]));
    await expectDbError(asUser(t.db, user, (tx) => tx.query(`insert into public.agents (organization_id, name) values ($1, 'Two')`, [starter])), 'VX402', 'PLAN_LIMIT_REACHED');
  });

  it('test runs are private to their creator', async () => {
    await asUser(t.db, manager, (tx) =>
      tx.query(`insert into public.agent_test_runs (organization_id, agent_id, config) values ($1, $2, '{}')`, [org, agentId]),
    );
    const third = await createTestUser(t.db);
    await addMemberViaInvitation(t.db, owner, org, third, 'manager');
    expect((await asUser(t.db, third, (tx) => tx.query(`select 1 from public.agent_test_runs`))).rows).toHaveLength(0);
    expect((await asUser(t.db, owner, (tx) => tx.query(`select 1 from public.agent_test_runs`))).rows).toHaveLength(1);
  });
});
