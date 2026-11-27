import type { Paginated, AuditLogDTO } from '@voxlead/shared-types';
import { paginationSchema } from '@voxlead/validation';
import { z } from 'zod';
import { HttpError } from '../http/errors.js';
import { defineRoute } from '../http/route.js';
import { toAuditLog, type AuditLogRow } from '../lib/mappers.js';

// Postgres timestamps have microsecond precision; JS Dates only milliseconds.
// The cursor therefore carries the exact DB value as text (UTC, 6 fractional digits).
const cursorSchema = z.object({
  c: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  i: z.uuid(),
});

function encodeCursor(createdAt: string, id: string) {
  return Buffer.from(JSON.stringify({ c: createdAt, i: id })).toString('base64url');
}

function decodeCursor(raw: string) {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
  } catch {
    throw new HttpError(422, 'VALIDATION_FAILED', 'Invalid cursor.');
  }
}

export const auditRoutes = [
  defineRoute({
    method: 'get',
    path: '/organizations/:orgId/audit-logs',
    summary: 'Organization audit log (newest first, cursor-paginated)',
    tag: 'Audit',
    permission: 'audit.read',
    query: paginationSchema,
    responses: { 200: 'Paginated<AuditLogDTO>' },
    handler: async ({ asUser, org, query }) => {
      const cursor = query.cursor ? decodeCursor(query.cursor) : null;
      const rows = await asUser(async (tx) => {
        const r = await tx.query<AuditLogRow & { cursor_ts: string }>(
          `select a.id, a.actor_user_id, p.email as actor_email, a.actor_type, a.action, a.entity_type,
                  a.entity_id, a.metadata, a.request_id, a.created_at,
                  to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
             from public.audit_logs a
             left join public.profiles p on p.id = a.actor_user_id
            where a.organization_id = $1
              and ($2::timestamptz is null or (a.created_at, a.id) < ($2::timestamptz, $3::uuid))
            order by a.created_at desc, a.id desc
            limit $4`,
          [org.id, cursor?.c ?? null, cursor?.i ?? null, query.limit + 1],
        );
        return r.rows;
      });
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      const data: Paginated<AuditLogDTO> = {
        items: page.map(toAuditLog),
        nextCursor: rows.length > query.limit && last ? encodeCursor(last.cursor_ts, last.id) : null,
      };
      return { data };
    },
  }),
];
