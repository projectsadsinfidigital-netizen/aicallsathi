import type { AuthClaims, Database, Queryable, RequestMeta } from './types.js';

async function applyRequestMeta(tx: Queryable, meta: RequestMeta) {
  await tx.query(
    `select set_config('voxlead.request_id', $1, true),
            set_config('voxlead.ip', $2, true),
            set_config('voxlead.user_agent', $3, true)`,
    [meta.requestId ?? '', meta.ip ?? '', (meta.userAgent ?? '').slice(0, 512)],
  );
}

/**
 * Runs `fn` in a transaction as the Postgres `authenticated` role with the
 * caller's verified JWT claims — exactly how Supabase PostgREST executes
 * requests — so Row Level Security applies to every query the API makes.
 *
 * Both settings are transaction-local (`set local` / `set_config(..., true)`),
 * so nothing leaks to the next user of a pooled connection.
 */
export function withUserContext<T>(
  db: Database,
  claims: AuthClaims,
  meta: RequestMeta,
  fn: (tx: Queryable) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await applyRequestMeta(tx, meta);
    await tx.query('set local role authenticated');
    return fn(tx);
  });
}

/**
 * Runs `fn` as `service_role` (bypasses RLS). Reserved for trusted system work
 * such as health checks, webhooks and background jobs. Never call this with
 * user-controlled organization IDs without performing authorization first.
 *
 * `actorUserId` attributes audit-log entries to the user on whose (already
 * authorized) behalf the work is done; it grants no extra privileges.
 */
export function withServiceContext<T>(
  db: Database,
  meta: RequestMeta,
  fn: (tx: Queryable) => Promise<T>,
  opts: { actorUserId?: string } = {},
): Promise<T> {
  return db.transaction(async (tx) => {
    const claims = opts.actorUserId ? JSON.stringify({ sub: opts.actorUserId, role: 'service_role' }) : '';
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
    await applyRequestMeta(tx, meta);
    await tx.query('set local role service_role');
    return fn(tx);
  });
}
