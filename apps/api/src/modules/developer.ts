/**
 * Developer console: public API access, request log (per API key), API docs link
 * and recent integration events. API keys themselves live in public-api.ts.
 */
import { withServiceContext } from '@voxlead/database';
import type { ApiRequestLogDTO, DeveloperOverviewDTO } from '@voxlead/shared-types';
import { defineRoute, type HandlerContext } from '../http/route.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const O = '/organizations/:orgId/developer';
const TAG = 'Developer console';
const apiBase = (ctx: Ctx) => ctx.deps.config.voice.publicApiUrl ?? `${ctx.req.protocol}://${ctx.req.get('host')}`;

export const developerRoutes = [
  defineRoute({
    method: 'get',
    path: O,
    summary: 'Developer overview: API access, last 24 hours, docs, recent integration events',
    tag: TAG,
    permission: 'api_keys.manage',
    responses: { 200: 'DeveloperOverviewDTO' },
    handler: async (ctx) => {
      const apiAccess = await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId }, async (tx) => {
        const ent = (await tx.query<Row>(`select app.organization_entitlements($1) as e`, [ctx.org.id])).rows[0]!.e;
        return !!ent?.hasAccess && !!ent?.features?.api_access;
      });
      const data = await ctx.asUser(async (tx) => {
        const last = (
          await tx.query<Row>(
            `select count(*)::int as requests, count(*) filter (where status >= 400)::int as errors from public.api_request_logs
              where organization_id = $1 and created_at >= now() - interval '24 hours'`,
            [ctx.org.id],
          )
        ).rows[0]!;
        const events = (
          await tx.query<Row>(
            `select e.id, e.event_type, e.ok, e.message, e.created_at, a.display_name from public.integration_events e
               left join public.provider_accounts a on a.id = e.provider_account_id
              where e.organization_id = $1 order by e.created_at desc limit 50`,
            [ctx.org.id],
          )
        ).rows;
        const base = apiBase(ctx);
        return {
          docsUrl: ctx.deps.config.enableApiDocs ? `${base}/api/docs` : null,
          publicApiBase: `${base}/api/v1/public`,
          apiAccess,
          last24h: { requests: last.requests, errors: last.errors },
          integrationEvents: events.map((e) => ({ id: e.id, accountName: e.display_name, eventType: e.event_type, ok: e.ok, message: e.message, createdAt: iso(e.created_at)! })),
        } satisfies DeveloperOverviewDTO;
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${O}/api-logs`,
    summary: 'Public API request log (latest 100)',
    tag: TAG,
    permission: 'api_keys.manage',
    responses: { 200: 'ApiRequestLogDTO[]' },
    handler: async (ctx) => {
      // api_keys is not readable by the authenticated role; the permission check above authorizes this org-scoped read.
      const { rows } = await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId }, (tx) =>
        tx.query<Row>(
          `select r.*, k.name as key_name, k.prefix from public.api_request_logs r left join public.api_keys k on k.id = r.api_key_id
            where r.organization_id = $1 order by r.created_at desc, r.id desc limit 100`,
          [ctx.org.id],
        ),
      );
      return {
        data: rows.map(
          (r): ApiRequestLogDTO => ({
            id: Number(r.id),
            apiKey: r.api_key_id ? { id: r.api_key_id, name: r.key_name, prefix: r.prefix } : null,
            requestId: r.request_id,
            method: r.method,
            path: r.path,
            status: r.status,
            durationMs: r.duration_ms,
            createdAt: iso(r.created_at)!,
          }),
        ),
      };
    },
  }),
];
