/**
 * Phase 3 CRM rules enforced by Postgres: role-based lead visibility, tenant
 * isolation, duplicate prevention, rule-based scoring, Do Not Contact, plan
 * gating and read-only access after expiry.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateTestSubscription,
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
let agent: TestUser;
let agent2: TestUser;
let viewer: TestUser;
let ownerB: TestUser;
let org: string;
let orgB: string;

const stageId = async (orgId: string, key: string) =>
  (await asService<{ id: string }>(t.db, `select id from public.lead_stages where organization_id = $1 and key = $2`, [orgId, key]))[0]!.id;

async function createLead(user: TestUser, orgId: string, contact: { email?: string; phone?: string; first_name?: string }, extra: Record<string, unknown> = {}) {
  return asUser(t.db, user, async (tx) => {
    const c = await tx.query<{ id: string }>(
      `insert into public.contacts (organization_id, first_name, email, phone) values ($1, $2, $3, $4) returning id`,
      [orgId, contact.first_name ?? 'Test', contact.email ?? null, contact.phone ?? null],
    );
    const cols = ['organization_id', 'contact_id', 'stage_id', ...Object.keys(extra)];
    const vals = [orgId, c.rows[0]!.id, await stageIdTx(tx, orgId), ...Object.values(extra)];
    const l = await tx.query<{ id: string }>(
      `insert into public.leads (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      vals,
    );
    return l.rows[0]!.id;
  });
}
const stageIdTx = async (tx: { query: (s: string, p?: unknown[]) => Promise<{ rows: Array<{ id: string }> }> }, orgId: string) =>
  (await tx.query(`select id from public.lead_stages where organization_id = $1 and is_default`, [orgId])).rows[0]!.id;

const lead = async (id: string) =>
  (await asService<Record<string, any>>(t.db, `select * from public.leads where id = $1`, [id]))[0]!;

beforeAll(async () => {
  t = await createTestDatabase();
  owner = await createTestUser(t.db, { email: 'owner@crm.test' });
  agent = await createTestUser(t.db, { email: 'agent@crm.test' });
  agent2 = await createTestUser(t.db, { email: 'agent2@crm.test' });
  viewer = await createTestUser(t.db, { email: 'viewer@crm.test' });
  ownerB = await createTestUser(t.db, { email: 'owner@crm-b.test' });
  org = await createTestOrganization(t.db, owner, 'CRM Co');
  orgB = await createTestOrganization(t.db, ownerB, 'CRM B');
  await addMemberViaInvitation(t.db, owner, org, agent, 'sales_agent');
  await addMemberViaInvitation(t.db, owner, org, agent2, 'sales_agent');
  await addMemberViaInvitation(t.db, owner, org, viewer, 'viewer');
});
afterAll(() => t.pglite.close());

describe('defaults', () => {
  it('seeds the default pipeline, sources and scoring rules for every organization', async () => {
    const stages = await asUser(t.db, viewer, (tx) =>
      tx.query<{ key: string; kind: string }>(`select key, kind from public.lead_stages where organization_id = $1 order by position`, [org]),
    );
    expect(stages.rows.map((s) => s.key)).toEqual(['new', 'contacted', 'interested', 'qualified', 'hot', 'appointment', 'converted', 'lost', 'do_not_contact']);
    expect(stages.rows.at(-1)?.kind).toBe('dnc');
    const [counts] = await asService<{ sources: number; rules: number }>(
      t.db,
      `select (select count(*)::int from public.lead_sources where organization_id = $1) sources,
              (select count(*)::int from public.lead_scoring_rules where organization_id = $1) rules`,
      [org],
    );
    expect(counts).toEqual({ sources: 9, rules: 11 });
  });
});

describe('visibility and permissions', () => {
  let ownerLead: string;
  let agentLead: string;

  beforeAll(async () => {
    ownerLead = await createLead(owner, org, { email: 'buyer1@x.test' });
    agentLead = await createLead(agent, org, { email: 'buyer2@x.test' }, { assigned_to: owner.id });
  });

  it('records the creator and auto-assigns leads created by agents to themselves', async () => {
    expect((await lead(agentLead)).assigned_to).toBe(agent.id);
    expect((await lead(ownerLead)).assigned_to).toBeNull();
    const acts = await asService<{ activity_type: string; actor_user_id: string }>(t.db, `select activity_type, actor_user_id from public.activities where lead_id = $1`, [agentLead]);
    expect(acts).toEqual([{ activity_type: 'lead.created', actor_user_id: agent.id }]);
  });

  it('agents see only their assigned leads (and those contacts); viewers see all', async () => {
    const mine = await asUser(t.db, agent, (tx) => tx.query<{ id: string }>(`select id from public.leads`));
    expect(mine.rows.map((r) => r.id)).toEqual([agentLead]);
    const contacts = await asUser(t.db, agent, (tx) => tx.query<{ email: string }>(`select email from public.contacts`));
    expect(contacts.rows.map((r) => r.email)).toEqual(['buyer2@x.test']);
    expect((await asUser(t.db, agent2, (tx) => tx.query(`select 1 from public.leads`))).rows).toHaveLength(0);
    expect((await asUser(t.db, viewer, (tx) => tx.query(`select 1 from public.leads`))).rows).toHaveLength(2);
  });

  it('agents cannot reassign or delete; viewers cannot write', async () => {
    await expectDbError(asUser(t.db, agent, (tx) => tx.query(`update public.leads set assigned_to = $2 where id = $1`, [agentLead, agent2.id])), 'VX403');
    await expectDbError(asUser(t.db, agent, (tx) => tx.query(`update public.leads set deleted_at = now() where id = $1`, [agentLead])), '42501');
    await expectDbError(asUser(t.db, agent, (tx) => tx.query(`select public.delete_leads($1, $2)`, [org, [agentLead]])), 'VX403');
    const v = await asUser(t.db, viewer, (tx) => tx.query(`update public.leads set title = 'hacked' returning id`));
    expect(v.rows).toHaveLength(0);
    await expectDbError(createLead(viewer, org, { email: 'v@x.test' }), '42501');
  });

  it('owners assign to members only, and soft-delete', async () => {
    await expectDbError(asUser(t.db, owner, (tx) => tx.query(`update public.leads set assigned_to = $2 where id = $1`, [ownerLead, ownerB.id])), 'VX422', 'INVALID_ASSIGNEE');
    await asUser(t.db, owner, (tx) => tx.query(`update public.leads set assigned_to = $2 where id = $1`, [ownerLead, agent2.id]));
    expect((await asUser(t.db, agent2, (tx) => tx.query(`select id from public.leads`))).rows.map((r) => r.id)).toEqual([ownerLead]);
    const del = await asUser(t.db, owner, (tx) => tx.query<{ n: number }>(`select public.delete_leads($1, $2) as n`, [org, [ownerLead]]));
    expect(del.rows[0]!.n).toBe(1);
    expect((await asUser(t.db, owner, (tx) => tx.query(`select 1 from public.leads where id = $1`, [ownerLead]))).rows).toHaveLength(0);
    expect((await lead(ownerLead)).deleted_by).toBe(owner.id);
    const types = (await asService<{ activity_type: string }>(t.db, `select activity_type from public.activities where lead_id = $1 order by created_at`, [ownerLead])).map((a) => a.activity_type);
    expect(types).toEqual(['lead.created', 'lead.assigned', 'lead.deleted']);
  });

  it('notes and activities follow lead visibility; only authors edit notes', async () => {
    await asUser(t.db, agent, (tx) => tx.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, 'Called, wants 2BHK')`, [org, agentLead]));
    expect((await asUser(t.db, agent2, (tx) => tx.query(`select 1 from public.lead_notes`))).rows).toHaveLength(0);
    expect((await asUser(t.db, agent2, (tx) => tx.query(`select 1 from public.activities where lead_id = $1`, [agentLead]))).rows).toHaveLength(0);
    const edited = await asUser(t.db, owner, (tx) => tx.query(`update public.lead_notes set body = 'changed' returning id`));
    expect(edited.rows).toHaveLength(0);
    expect((await lead(agentLead)).engagement_count).toBe(1);
  });

  it('other tenants see nothing', async () => {
    for (const table of ['leads', 'contacts', 'lead_notes', 'activities', 'tasks', 'lead_stages', 'lead_scoring_rules']) {
      const { rows } = await asUser(t.db, ownerB, (tx) => tx.query(`select 1 from public.${table} where organization_id = $1`, [org]));
      expect(rows, table).toHaveLength(0);
    }
    // Cannot attach own lead to a foreign stage.
    const foreignStage = await stageId(org, 'new');
    await expectDbError(
      asUser(t.db, ownerB, async (tx) => {
        const c = await tx.query<{ id: string }>(`insert into public.contacts (organization_id, first_name) values ($1, 'x') returning id`, [orgB]);
        return tx.query(`insert into public.leads (organization_id, contact_id, stage_id) values ($1, $2, $3)`, [orgB, c.rows[0]!.id, foreignStage]);
      }),
      'VX422',
      'INVALID_STAGE',
    );
  });
});

describe('duplicates, scoring and Do Not Contact', () => {
  it('prevents duplicate contacts by email (case-insensitive) and phone', async () => {
    await createLead(owner, org, { email: 'dup@x.test', phone: '+919876543210' });
    await expectDbError(createLead(owner, org, { email: 'DUP@x.test' }), '23505');
    await expectDbError(createLead(owner, org, { phone: '+919876543210' }), '23505');
    await createLead(ownerB, orgB, { email: 'dup@x.test' }); // other tenants are independent
  });

  it('scores leads with the configurable rules (never AI confidence)', async () => {
    const id = await createLead(owner, org, { email: 'hot@x.test' }, {
      requirements: '3BHK near metro',
      budget_amount: 9_000_000,
      purchase_timeline: 'within_1_month',
      appointment_interest: true,
      last_call_outcome: 'interested',
      location: 'Pune',
    });
    const l = await lead(id);
    // 20 call + 20 appointment + 20 timeline + 15 budget + 10 requirements + 5 location = 90
    expect(l.score).toBe(90);
    expect(l.score_breakdown.map((b: { name: string }) => b.name)).toContain('Wants an appointment');
    const hot = await stageId(org, 'hot');
    await asUser(t.db, owner, (tx) => tx.query(`update public.leads set stage_id = $2 where id = $1`, [id, hot]));
    expect((await lead(id)).score).toBe(100);
  });

  it('Do Not Contact zeroes the score and flags the contact', async () => {
    const id = await createLead(owner, org, { email: 'stop@x.test' }, { last_call_outcome: 'interested' });
    const dnc = await stageId(org, 'do_not_contact');
    await asUser(t.db, owner, (tx) => tx.query(`update public.leads set stage_id = $2 where id = $1`, [id, dnc]));
    const l = await lead(id);
    expect(l.score).toBe(0);
    const [c] = await asService<{ do_not_contact: boolean }>(t.db, `select do_not_contact from public.contacts where id = $1`, [l.contact_id]);
    expect(c?.do_not_contact).toBe(true);
  });

  it('rule changes apply after rescoring; only crm.configure may rescore', async () => {
    const id = await createLead(owner, org, { email: 'rule@x.test' }, { location: 'Mumbai' });
    expect((await lead(id)).score).toBe(5);
    await asUser(t.db, owner, (tx) =>
      tx.query(`insert into public.lead_scoring_rules (organization_id, name, criterion, params, points) values ($1, 'Mumbai', 'location_in', '{"values":["mumbai"]}', 30)`, [org]),
    );
    await asUser(t.db, owner, (tx) => tx.query(`select public.rescore_organization_leads($1)`, [org]));
    expect((await lead(id)).score).toBe(35);
    await expectDbError(asUser(t.db, agent, (tx) => tx.query(`select public.rescore_organization_leads($1)`, [org])), 'VX403');
  });

  it('tasks set the next follow-up; completing counts as engagement', async () => {
    const id = await createLead(owner, org, { email: 'task@x.test' });
    const due = new Date(Date.now() + 86_400_000).toISOString();
    const task = await asUser(t.db, owner, (tx) =>
      tx.query<{ id: string }>(`insert into public.tasks (organization_id, lead_id, title, due_at) values ($1, $2, 'Call back', $3) returning id`, [org, id, due]),
    );
    expect(new Date((await lead(id)).next_follow_up_at).toISOString()).toBe(due);
    await asUser(t.db, owner, (tx) => tx.query(`update public.tasks set status = 'done' where id = $1`, [task.rows[0]!.id]));
    const l = await lead(id);
    expect(l.next_follow_up_at).toBeNull();
    expect(l.engagement_count).toBe(1);
  });
});

describe('custom fields and plan gating', () => {
  it('validates custom values against the field type and options', async () => {
    const [field] = (
      await asUser(t.db, owner, (tx) =>
        tx.query<{ id: string }>(
          `insert into public.lead_custom_fields (organization_id, key, label, field_type, options) values ($1, 'bhk', 'BHK', 'select', '["1BHK","2BHK","3BHK"]') returning id`,
          [org],
        ),
      )
    ).rows;
    const id = await createLead(owner, org, { email: 'cf@x.test' });
    await asUser(t.db, owner, (tx) => tx.query(`insert into public.lead_custom_values (organization_id, lead_id, field_id, value) values ($1, $2, $3, '"2BHK"')`, [org, id, field!.id]));
    await expectDbError(
      asUser(t.db, owner, (tx) => tx.query(`update public.lead_custom_values set value = '"5BHK"' where lead_id = $1`, [id])),
      'VX422',
      'INVALID_CUSTOM_VALUE',
    );
    await expectDbError(
      asUser(t.db, owner, (tx) => tx.query(`update public.lead_custom_values set value = '3' where lead_id = $1`, [id])),
      'VX422',
      'INVALID_CUSTOM_VALUE',
    );
  });

  it('Starter has the CRM but not custom fields, custom pipelines or scoring-rule editing', async () => {
    const user = await createTestUser(t.db);
    const starter = await createTestOrganization(t.db, user, 'Starter CRM', { plan: 'starter' });
    await createLead(user, starter, { email: 's@x.test' });
    await expectDbError(
      asUser(t.db, user, (tx) => tx.query(`insert into public.lead_custom_fields (organization_id, key, label, field_type) values ($1, 'x', 'X', 'text')`, [starter])),
      '42501',
    );
    await expectDbError(
      asUser(t.db, user, (tx) => tx.query(`insert into public.lead_stages (organization_id, key, name) values ($1, 'extra', 'Extra')`, [starter])),
      '42501',
    );
    await expectDbError(
      asUser(t.db, user, (tx) => tx.query(`insert into public.lead_scoring_rules (organization_id, name, criterion, points) values ($1, 'x', 'has_location', 5)`, [starter])),
      '42501',
    );
  });

  it('an expired organization keeps read access to its CRM data but cannot write', async () => {
    const user = await createTestUser(t.db);
    const expired = await createTestOrganization(t.db, user, 'Expired CRM', { plan: 'growth' });
    await createLead(user, expired, { email: 'keep@x.test' });
    await activateTestSubscription(t.db, expired, 'growth', { status: 'expired' });
    await asService(t.db, `update public.subscriptions set status = 'expired' where organization_id = $1`, [expired]);
    expect((await asUser(t.db, user, (tx) => tx.query(`select 1 from public.leads`))).rows.length).toBeGreaterThanOrEqual(1);
    await expectDbError(createLead(user, expired, { email: 'new@x.test' }), '42501');
    const upd = await asUser(t.db, user, (tx) => tx.query(`update public.leads set title = 'x' where organization_id = $1 returning id`, [expired]));
    expect(upd.rows).toHaveLength(0);
  });
});
