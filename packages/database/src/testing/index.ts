/**
 * Test harness: a fresh, isolated, in-process Postgres (PGlite) per call with
 * the Supabase shim and ALL real migrations from supabase/migrations applied.
 * Zero external services required.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { withUserContext } from '../context.js';
import type { AuthClaims, Database, Queryable } from '../types.js';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '../../../..');
export const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations');

export function listMigrationFiles(dir = MIGRATIONS_DIR): string[] {
  return readdirSync(dir)
    .filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((f) => join(dir, f));
}

export interface TestDatabase {
  db: Database;
  pglite: PGlite;
}

export function wrapPglite(pglite: PGlite): Database {
  return {
    query: (sql, params) => pglite.query(sql, params as unknown[]),
    transaction: (fn) =>
      pglite.transaction((tx) => fn({ query: (sql, params) => tx.query(sql, params as unknown[]) })),
    close: () => pglite.close(),
  } as Database;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const pglite = await PGlite.create();
  await pglite.exec(readFileSync(join(here, 'supabase-shim.sql'), 'utf8'));
  for (const file of listMigrationFiles()) {
    try {
      await pglite.exec(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`Migration failed: ${file}\n${(error as Error).message}`);
    }
  }
  return { db: wrapPglite(pglite), pglite };
}

export interface TestUser {
  id: string;
  email: string;
  claims: AuthClaims;
}

/** Creates an auth.users row (the profile is created by the migration trigger). */
export async function createTestUser(
  db: Database,
  opts: { email?: string; fullName?: string; confirmed?: boolean } = {},
): Promise<TestUser> {
  const id = randomUUID();
  const email = (opts.email ?? `user-${id.slice(0, 8)}@example.test`).toLowerCase();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
     values ($1, $2, $3::jsonb, case when $4 then now() else null end)`,
    [id, email, JSON.stringify({ full_name: opts.fullName ?? 'Test User' }), opts.confirmed ?? true],
  );
  return { id, email, claims: { sub: id, email, role: 'authenticated', aud: 'authenticated' } };
}

/** Run SQL as a given user with RLS enforced. */
export function asUser<T>(db: Database, user: TestUser, fn: (tx: Queryable) => Promise<T>) {
  return withUserContext(db, user.claims, { requestId: 'test' }, fn);
}

/**
 * Creates an organization owned by `owner` through the real RPC. By default it
 * also gets an active paid subscription (`plan`) so feature tests are not
 * blocked by billing; pass `plan: null` for an organization without one.
 */
export async function createTestOrganization(
  db: Database,
  owner: TestUser,
  name = 'Test Org',
  opts: { plan?: string | null } = {},
): Promise<string> {
  const slug = `org-${randomUUID().slice(0, 8)}`;
  const { rows } = await asUser(db, owner, (tx) =>
    tx.query<{ id: string }>(`select public.create_organization($1, $2) as id`, [name, slug]),
  );
  const orgId = rows[0]!.id;
  const plan = opts.plan === undefined ? 'business' : opts.plan;
  if (plan) await activateTestSubscription(db, orgId, plan);
  return orgId;
}

/**
 * Gives an organization an active monthly INR subscription directly (bypassing
 * checkout, as trusted test setup). Replaces any live subscription.
 */
export async function activateTestSubscription(
  db: Database,
  orgId: string,
  planKey = 'business',
  opts: { periodEnd?: string; status?: string } = {},
): Promise<string> {
  await db.query(
    `update public.subscriptions set status = 'canceled', ended_at = now()
      where organization_id = $1 and status in ('trialing', 'active', 'past_due', 'paused')`,
    [orgId],
  );
  const { rows } = await db.query<{ id: string }>(
    `insert into public.subscriptions
       (organization_id, plan_id, plan_price_id, status, provider, environment,
        current_period_start, current_period_end)
     select $1, p.id, pp.id, $3, 'manual', 'mock', now(), coalesce($4::timestamptz, now() + interval '30 days')
       from public.plans p
       join public.plan_prices pp on pp.plan_id = p.id and pp.billing_interval = 'month'
                                 and pp.currency = 'INR' and pp.status = 'active'
      where p.key = $2
     returning id`,
    [orgId, planKey, opts.status ?? 'active', opts.periodEnd ?? null],
  );
  if (!rows[0]) throw new Error(`No active INR monthly price for plan "${planKey}"`);
  return rows[0].id;
}

/**
 * Adds `user` to `orgId` with `role` via the real invitation flow
 * (invite as `inviter`, accept as `user`).
 */
export async function addMemberViaInvitation(
  db: Database,
  inviter: TestUser,
  orgId: string,
  user: TestUser,
  role: string,
): Promise<void> {
  const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 11);
  await asUser(db, inviter, (tx) =>
    tx.query(
      `insert into public.invitations (organization_id, email, role_id, token_hash)
       values ($1, $2, (select id from public.roles where key = $3 and organization_id is null),
               encode(sha256(convert_to($4, 'UTF8')), 'hex'))`,
      [orgId, user.email, role, token],
    ),
  );
  await asUser(db, user, (tx) => tx.query(`select public.accept_invitation($1)`, [token]));
}
