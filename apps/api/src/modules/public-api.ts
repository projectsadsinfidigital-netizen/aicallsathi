/**
 * Public API (server-to-server) authenticated with organization API keys:
 *   Authorization: Bearer vxk_…   or   X-Api-Key: vxk_…
 * Keys are stored only as SHA-256 hashes and shown once. Each key has scopes,
 * an optional expiry, and a per-key rate limit. Requires the `api_access` plan feature.
 * Leads created here are never called or messaged automatically.
 */
import { createHash, randomBytes } from 'node:crypto';
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { ApiKeyDTO, ApiKeyScope, CreatedApiKeyDTO, PublicLeadDTO } from '@voxlead/shared-types';
import { createApiKeySchema, publicCreateLeadSchema, publicLeadListQuerySchema } from '@voxlead/validation';
import { createLead, withSavepoint } from '../crm/service.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const O = '/organizations/:orgId';

function toKey(r: Row): ApiKeyDTO {
  return { id: r.id, name: r.name, prefix: r.prefix, scopes: r.scopes, lastUsedAt: iso(r.last_used_at), expiresAt: iso(r.expires_at), revokedAt: iso(r.revoked_at), createdAt: iso(r.created_at)! };
}

// Per-key fixed-window rate limit (in memory: fine for one API instance; use Redis when scaling out).
const windows = new Map<string, { start: number; count: number }>();
function rateLimit(keyId: string, max: number, windowMs: number) {
  const now = Date.now();
  const w = windows.get(keyId);
  if (!w || now - w.start >= windowMs) windows.set(keyId, { start: now, count: 1 });
  else if (++w.count > max) throw fail(429, 'RATE_LIMITED');
}

/**
 * Records the request in the developer console log once the response is sent
 * (method, path, status, duration — no bodies, no IP). Failures never affect the response.
 */
function logRequest(ctx: Ctx, orgId: string, keyId: string) {
  const started = Date.now();
  ctx.res.on('finish', () => {
    withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId }, (tx) =>
      tx.query(`insert into public.api_request_logs (organization_id, api_key_id, request_id, method, path, status, duration_ms) values ($1, $2, $3, $4, $5, $6, $7)`, [
        orgId,
        keyId,
        ctx.req.requestId?.slice(0, 100) ?? null,
        ctx.req.method,
        ctx.req.originalUrl.split('?')[0]!.slice(0, 300),
        ctx.res.statusCode,
        Date.now() - started,
      ]),
    ).catch((e) => ctx.deps.logger.warn({ err: e }, 'api request log failed'));
  });
}

/** Authenticates the API key and returns its organization. */
async function apiKey(ctx: Ctx, scope: ApiKeyScope): Promise<{ orgId: string; keyId: string }> {
  const header = ctx.req.get('authorization') ?? '';
  const raw = (header.toLowerCase().startsWith('bearer ') ? header.slice(7) : ctx.req.get('x-api-key') ?? '').trim();
  if (!raw.startsWith('vxk_')) throw fail(401, 'API_KEY_REQUIRED');
  const key = await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip }, async (tx) => {
    const k = (
      await tx.query<Row>(
        `select k.*, o.status as org_status, app.organization_entitlements(k.organization_id) as ent
           from public.api_keys k join public.organizations o on o.id = k.organization_id
          where k.key_hash = $1 and k.revoked_at is null and (k.expires_at is null or k.expires_at > now())`,
        [sha256(raw)],
      )
    ).rows[0];
    if (k && (!k.last_used_at || Date.now() - new Date(k.last_used_at).getTime() > 60_000)) await tx.query(`update public.api_keys set last_used_at = now() where id = $1`, [k.id]);
    return k;
  });
  if (!key) throw fail(401, 'INVALID_API_KEY');
  logRequest(ctx, key.organization_id, key.id);
  if (key.org_status !== 'active') throw fail(403, 'ORGANIZATION_NOT_ACTIVE');
  if (!key.ent?.hasAccess || !key.ent?.features?.api_access) throw fail(403, 'FEATURE_NOT_IN_PLAN');
  if (!(key.scopes as string[]).includes(scope)) throw fail(403, 'API_KEY_SCOPE_MISSING', { required: scope });
  rateLimit(key.id, ctx.deps.config.rateLimit.max, ctx.deps.config.rateLimit.windowMs);
  return { orgId: key.organization_id, keyId: key.id };
}

const LEAD_SELECT = `
  select l.id, l.title, l.score, l.created_at, l.updated_at, s.key as stage, src.key as source,
         c.first_name, c.last_name, c.email, c.phone, c.company
    from public.leads l join public.contacts c on c.id = l.contact_id join public.lead_stages s on s.id = l.stage_id
    left join public.lead_sources src on src.id = l.source_id`;

function toPublicLead(r: Row): PublicLeadDTO {
  return {
    id: r.id,
    title: r.title,
    stage: r.stage,
    source: r.source,
    score: r.score ?? 0,
    contact: { firstName: r.first_name, lastName: r.last_name, email: r.email, phone: r.phone, company: r.company },
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

const svc = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) => withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn);

export const publicApiRoutes = [
  // ------------------------------------------------------------ key management (dashboard)
  defineRoute({
    method: 'get',
    path: `${O}/api-keys`,
    summary: 'API keys (the full key is never shown again)',
    tag: 'API keys',
    permission: 'api_keys.manage',
    responses: { 200: 'ApiKeyDTO[]' },
    handler: async (ctx) => {
      const { rows } = await svc(ctx, (tx) => tx.query<Row>(`select * from public.api_keys where organization_id = $1 order by revoked_at nulls first, created_at desc`, [ctx.org.id]));
      return { data: rows.map(toKey) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/api-keys`,
    summary: 'Create an API key — the key is returned ONCE',
    tag: 'API keys',
    permission: 'api_keys.manage',
    requireActiveOrg: true,
    billing: { feature: 'api_access' },
    sensitive: true,
    body: createApiKeySchema,
    responses: { 201: 'CreatedApiKeyDTO' },
    handler: async (ctx) => {
      const key = `vxk_${randomBytes(32).toString('base64url')}`;
      const r = await withServiceContext(
        ctx.deps.db,
        { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') },
        async (tx) => {
          const row = (
            await tx.query<Row>(
              `insert into public.api_keys (organization_id, name, prefix, key_hash, scopes, created_by, expires_at)
               values ($1, $2, $3, $4, $5, $6, case when $7::int is null then null else now() + make_interval(days => $7::int) end) returning *`,
              [ctx.org.id, ctx.body.name, key.slice(0, 12), sha256(key), [...new Set(ctx.body.scopes)], ctx.userId, ctx.body.expiresInDays ?? null],
            )
          ).rows[0]!;
          await tx.query(`select app.write_audit_log($1, 'api_key.created', 'api_key', $2, $3::jsonb)`, [ctx.org.id, row.id, JSON.stringify({ name: row.name, scopes: row.scopes })]);
          return row;
        },
        { actorUserId: ctx.userId },
      );
      return { status: 201, data: { ...toKey(r), key } satisfies CreatedApiKeyDTO };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${O}/api-keys/:keyId/revoke`,
    summary: 'Revoke an API key immediately',
    tag: 'API keys',
    permission: 'api_keys.manage',
    responses: { 200: 'ApiKeyDTO' },
    handler: async (ctx) => {
      const r = await withServiceContext(
        ctx.deps.db,
        { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') },
        async (tx) => {
          const row = (await tx.query<Row>(`update public.api_keys set revoked_at = now() where id = $1 and organization_id = $2 and revoked_at is null returning *`, [ctx.params.keyId, ctx.org.id])).rows[0];
          if (row) await tx.query(`select app.write_audit_log($1, 'api_key.revoked', 'api_key', $2, $3::jsonb)`, [ctx.org.id, row.id, JSON.stringify({ name: row.name })]);
          return row;
        },
        { actorUserId: ctx.userId },
      );
      if (!r) throw fail(404, 'NOT_FOUND');
      return { data: toKey(r) };
    },
  }),

  // ------------------------------------------------------------ public endpoints (API key)
  defineRoute({
    method: 'post',
    path: '/public/leads',
    summary: 'Create a lead (scope leads:write). Optional consent evidence per channel.',
    tag: 'Public API',
    auth: false,
    body: publicCreateLeadSchema,
    responses: { 201: 'PublicLeadDTO', 401: 'Missing or invalid API key', 409: 'Open lead exists (details.leadId)' },
    handler: async (ctx) => {
      const { orgId } = await apiKey(ctx, 'leads:write');
      const b = ctx.body;
      const lead = await svc(ctx, async (tx) => {
        await tx.query(`insert into public.lead_sources (organization_id, key, name) values ($1, 'api', 'API') on conflict do nothing`, [orgId]);
        const sourceId = (await tx.query<{ id: string }>(`select id from public.lead_sources where organization_id = $1 and key = 'api'`, [orgId])).rows[0]!.id;
        const id = await withSavepoint(tx, () =>
          createLead(tx, orgId, {
            contact: { firstName: b.firstName ?? null, lastName: b.lastName ?? null, email: b.email ?? null, phone: b.phone ?? null, company: b.company ?? null },
            title: b.title,
            requirements: b.requirements,
            location: b.location,
            utmSource: b.utmSource,
            utmMedium: b.utmMedium,
            utmCampaign: b.utmCampaign,
            sourceId,
          } as never),
        );
        const contactId = (await tx.query<{ contact_id: string }>(`select contact_id from public.leads where id = $1`, [id])).rows[0]!.contact_id;
        for (const c of b.consents ?? []) {
          await tx.query(
            `insert into public.consent_records (organization_id, contact_id, channel, purpose, source, evidence, policy_version)
             select $1, $2, $3, $4, 'api', $5, $6 where not exists (select 1 from public.consent_records where contact_id = $2 and channel = $3 and withdrawn_at is null)`,
            [orgId, contactId, c.channel, c.purpose, c.evidence, c.policyVersion ?? null],
          );
        }
        return (await tx.query<Row>(`${LEAD_SELECT} where l.id = $1`, [id])).rows[0]!;
      });
      return { status: 201, data: toPublicLead(lead) };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/public/leads',
    summary: 'List leads, newest updates first (scope leads:read)',
    tag: 'Public API',
    auth: false,
    query: publicLeadListQuerySchema,
    responses: { 200: '{ items: PublicLeadDTO[], page, pageSize, total }' },
    handler: async (ctx) => {
      const { orgId } = await apiKey(ctx, 'leads:read');
      const q = ctx.query;
      const { rows, total } = await svc(ctx, async (tx) => {
        const where = `where l.organization_id = $1 and l.deleted_at is null and ($2::timestamptz is null or l.updated_at >= $2)`;
        const total = (await tx.query<{ n: number }>(`select count(*)::int n from public.leads l ${where}`, [orgId, q.updatedSince ?? null])).rows[0]!.n;
        const rows = (await tx.query<Row>(`${LEAD_SELECT} ${where} order by l.updated_at desc, l.id limit $3 offset $4`, [orgId, q.updatedSince ?? null, q.pageSize, (q.page - 1) * q.pageSize])).rows;
        return { rows, total };
      });
      return { data: { items: rows.map(toPublicLead), page: q.page, pageSize: q.pageSize, total } };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/public/leads/:leadId',
    summary: 'Get a lead (scope leads:read)',
    tag: 'Public API',
    auth: false,
    responses: { 200: 'PublicLeadDTO', 404: 'Not found' },
    handler: async (ctx) => {
      const { orgId } = await apiKey(ctx, 'leads:read');
      const r = await svc(ctx, async (tx) => (await tx.query<Row>(`${LEAD_SELECT} where l.organization_id = $1 and l.id = $2 and l.deleted_at is null`, [orgId, ctx.params.leadId])).rows[0]);
      if (!r) throw fail(404, 'LEAD_NOT_FOUND');
      return { data: toPublicLead(r) };
    },
  }),
];
