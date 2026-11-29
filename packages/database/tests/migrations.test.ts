import { PERMISSION_KEYS, ROLE_KEYS, ROLE_RANKS } from '@voxlead/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, createTestUser, listMigrationFiles, type TestDatabase } from '../src/testing/index.js';

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => {
  await t.db.close();
});

describe('migrations', () => {
  it('applies every migration file in order', () => {
    expect(listMigrationFiles().length).toBeGreaterThanOrEqual(3);
  });

  it('enables RLS on EVERY table in the public schema', async () => {
    const { rows } = await t.db.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    const withoutRls = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname);
    expect(withoutRls).toEqual([]);
  });

  it('grants anon NO privileges on any public table', async () => {
    const { rows } = await t.db.query<{ relname: string }>(
      `select c.relname
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (has_table_privilege('anon', c.oid, 'select')
            or has_table_privilege('anon', c.oid, 'insert')
            or has_table_privilege('anon', c.oid, 'update')
            or has_table_privilege('anon', c.oid, 'delete'))`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it('does not let anon execute any VoxLead RPC', async () => {
    const { rows } = await t.db.query<{ proname: string }>(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app') and has_function_privilege('anon', p.oid, 'execute')`,
    );
    expect(rows.map((r) => r.proname)).toEqual([]);
  });

  it('pins search_path on every SECURITY DEFINER function', async () => {
    const { rows } = await t.db.query<{ proname: string }>(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app') and p.prosecdef
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`,
    );
    expect(rows.map((r) => r.proname)).toEqual([]);
  });

  it('seeds system roles that match @voxlead/shared-types', async () => {
    const { rows } = await t.db.query<{ key: string; rank: number }>(
      `select key, rank from public.roles where organization_id is null order by rank desc`,
    );
    expect(rows.map((r) => r.key)).toEqual([...ROLE_KEYS]);
    for (const r of rows) expect(r.rank).toBe(ROLE_RANKS[r.key as keyof typeof ROLE_RANKS]);
  });

  it('seeds permissions that match @voxlead/shared-types', async () => {
    const { rows } = await t.db.query<{ key: string }>(`select key from public.permissions order by key`);
    expect(rows.map((r) => r.key)).toEqual([...PERMISSION_KEYS].sort());
  });

  it('maps permissions to roles as designed', async () => {
    const { rows } = await t.db.query<{ role: string; perms: string[] }>(
      `select r.key as role, array_agg(p.key order by p.key) as perms
         from public.roles r
         join public.role_permissions rp on rp.role_id = r.id
         join public.permissions p on p.id = rp.permission_id
        group by r.key`,
    );
    const byRole = Object.fromEntries(rows.map((r) => [r.role, r.perms]));
    expect(byRole.owner).toEqual([...PERMISSION_KEYS].sort());
    expect(byRole.admin).toEqual([...PERMISSION_KEYS].filter((k) => k !== 'org.delete').sort());
    expect(byRole.manager).toEqual(
      ['agents.manage', 'agents.read', 'appointments.manage', 'calendars.manage', 'calls.make', 'calls.read', 'campaigns.manage', 'integrations.read', 'leads.assign', 'leads.delete', 'leads.import_export', 'leads.read', 'leads.view_all', 'leads.write', 'members.read', 'messages.read', 'messages.send', 'org.read', 'reports.read', 'support.manage', 'websites.read', 'workflows.manage'],
    );
    expect(byRole.sales_agent).toEqual(['agents.read', 'appointments.manage', 'calls.make', 'calls.read', 'leads.read', 'leads.write', 'members.read', 'messages.read', 'messages.send', 'org.read']);
    expect(byRole.viewer).toEqual(['agents.read', 'calls.read', 'leads.read', 'leads.view_all', 'members.read', 'org.read', 'reports.read']);
  });

  it('creates a profile automatically for each new auth user', async () => {
    const user = await createTestUser(t.db, { email: 'Mixed.Case@Example.TEST', fullName: '  Priya  ' });
    const { rows } = await t.db.query<{ email: string; full_name: string }>(
      `select email, full_name from public.profiles where id = $1`,
      [user.id],
    );
    expect(rows[0]).toEqual({ email: 'mixed.case@example.test', full_name: 'Priya' });
  });

  it('syncs profile email when the auth email changes', async () => {
    const user = await createTestUser(t.db);
    await t.db.query(`update auth.users set email = 'changed@example.test' where id = $1`, [user.id]);
    const { rows } = await t.db.query<{ email: string }>(`select email from public.profiles where id = $1`, [user.id]);
    expect(rows[0]?.email).toBe('changed@example.test');
  });
});
