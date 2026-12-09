/**
 * Support tickets. Customers (support.manage) open and reply to tickets for their
 * organization — also while it is suspended or unpaid. VoxLead staff (Superadmins)
 * answer every ticket and can add internal notes that customers never see.
 * Customer reads go through RLS; writes run as the service role, audited.
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { SupportMessageDTO, SupportTicketDetailDTO, SupportTicketDTO } from '@voxlead/shared-types';
import { adminTicketListQuerySchema, adminTicketReplySchema, adminTicketUpdateSchema, createTicketSchema, ticketListQuerySchema, ticketReplySchema } from '@voxlead/validation';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const T = '/organizations/:orgId/support/tickets';
const A = '/admin/support/tickets';
const STAFF_NAME = 'AI Call Sathi Support';

const svc = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) =>
  withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });
const audit = (tx: Queryable, orgId: string, action: string, id: string, meta: object) =>
  tx.query(`select app.write_audit_log($1, $2, 'support_ticket', $3, $4::jsonb)`, [orgId, action, id, JSON.stringify(meta)]);

const TICKET_SELECT = `
  select t.*, o.name as org_name, cp.full_name as cb_name, cp.email as cb_email, ap.full_name as as_name, ap.email as as_email
    from public.support_tickets t
    join public.organizations o on o.id = t.organization_id
    left join public.profiles cp on cp.id = t.created_by
    left join public.profiles ap on ap.id = t.assigned_to`;

function toTicket(r: Row, staffView: boolean): SupportTicketDTO {
  return {
    id: r.id,
    number: Number(r.number),
    organization: { id: r.organization_id, name: r.org_name },
    subject: r.subject,
    category: r.category,
    priority: r.priority,
    status: r.status,
    prioritySupport: r.priority_support,
    createdBy: r.created_by ? { id: r.created_by, name: r.cb_name ?? r.cb_email ?? 'Team member' } : null,
    assignedTo: r.assigned_to ? (staffView ? { id: r.assigned_to, name: r.as_name ?? r.as_email } : { id: r.assigned_to, name: STAFF_NAME }) : null,
    lastMessageAt: iso(r.last_message_at)!,
    resolvedAt: iso(r.resolved_at),
    createdAt: iso(r.created_at)!,
  };
}

async function messagesOf(tx: Queryable, ticketId: string, staffView: boolean): Promise<SupportMessageDTO[]> {
  const { rows } = await tx.query<Row>(
    `select m.*, p.full_name, p.email from public.support_ticket_messages m left join public.profiles p on p.id = m.author_id
      where m.ticket_id = $1 ${staffView ? '' : 'and not m.internal'} order by m.created_at`,
    [ticketId],
  );
  return rows.map((m) => ({
    id: m.id,
    authorType: m.author_type,
    authorName: m.author_type === 'staff' && !staffView ? STAFF_NAME : (m.full_name ?? m.email ?? (m.author_type === 'staff' ? STAFF_NAME : 'Team member')),
    body: m.body,
    internal: m.internal,
    createdAt: iso(m.created_at)!,
  }));
}

async function lockTicket(tx: Queryable, id: string, orgId?: string): Promise<Row> {
  const r = (await tx.query<Row>(`select * from public.support_tickets where id = $1 ${orgId ? 'and organization_id = $2' : ''} for update`, orgId ? [id, orgId] : [id])).rows[0];
  if (!r) throw fail(404, 'TICKET_NOT_FOUND');
  return r;
}

async function addMessage(tx: Queryable, t: Row, authorId: string, authorType: 'customer' | 'staff', body: string, internal = false) {
  await tx.query(`insert into public.support_ticket_messages (ticket_id, organization_id, author_id, author_type, body, internal) values ($1, $2, $3, $4, $5, $6)`, [
    t.id,
    t.organization_id,
    authorId,
    authorType,
    body,
    internal,
  ]);
}

export const supportRoutes = [
  // ---------------------------------------------------------------- customers
  defineRoute({
    method: 'get',
    path: T,
    summary: 'Support tickets of the organization',
    tag: 'Support',
    permission: 'support.manage',
    query: ticketListQuerySchema,
    responses: { 200: 'SupportTicketDTO[]' },
    handler: async (ctx) => {
      const { rows } = await ctx.asUser((tx) =>
        tx.query<Row>(`${TICKET_SELECT} where t.organization_id = $1 and ($2::text is null or t.status = $2) order by t.last_message_at desc limit 200`, [ctx.org.id, ctx.query.status ?? null]),
      );
      return { data: rows.map((r) => toTicket(r, false)) };
    },
  }),
  defineRoute({
    method: 'post',
    path: T,
    summary: 'Open a support ticket (also available while the organization is suspended or unpaid)',
    tag: 'Support',
    permission: 'support.manage',
    sensitive: true,
    body: createTicketSchema,
    responses: { 201: 'SupportTicketDetailDTO' },
    handler: async (ctx) => {
      const id = await svc(ctx, async (tx) => {
        const open = (await tx.query<{ n: number }>(`select count(*)::int as n from public.support_tickets where organization_id = $1 and status in ('open', 'pending')`, [ctx.org.id])).rows[0]!.n;
        if (open >= 20) throw fail(429, 'TOO_MANY_OPEN_TICKETS');
        const t = (
          await tx.query<Row>(
            `insert into public.support_tickets (organization_id, subject, category, priority, priority_support, created_by)
             values ($1, $2, $3, $4, coalesce((app.organization_entitlements($1) -> 'features' ->> 'priority_support')::boolean, false), $5) returning *`,
            [ctx.org.id, ctx.body.subject, ctx.body.category, ctx.body.priority, ctx.userId],
          )
        ).rows[0]!;
        await addMessage(tx, t, ctx.userId, 'customer', ctx.body.body);
        await audit(tx, ctx.org.id, 'support.ticket_created', t.id, { number: Number(t.number), category: t.category });
        return t.id as string;
      });
      const data = await ctx.asUser(async (tx) => ({ ...toTicket((await tx.query<Row>(`${TICKET_SELECT} where t.id = $1`, [id])).rows[0]!, false), messages: await messagesOf(tx, id, false) }));
      return { status: 201, data: data satisfies SupportTicketDetailDTO };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${T}/:ticketId`,
    summary: 'A ticket with its conversation (internal staff notes are never included)',
    tag: 'Support',
    permission: 'support.manage',
    responses: { 200: 'SupportTicketDetailDTO' },
    handler: async (ctx) => {
      const data = await ctx.asUser(async (tx) => {
        const r = (await tx.query<Row>(`${TICKET_SELECT} where t.organization_id = $1 and t.id = $2`, [ctx.org.id, ctx.params.ticketId])).rows[0];
        if (!r) throw fail(404, 'TICKET_NOT_FOUND');
        return { ...toTicket(r, false), messages: await messagesOf(tx, r.id, false) } satisfies SupportTicketDetailDTO;
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${T}/:ticketId/messages`,
    summary: 'Reply to a ticket (reopens a resolved ticket)',
    tag: 'Support',
    permission: 'support.manage',
    body: ticketReplySchema,
    responses: { 201: 'Created', 409: 'Ticket closed' },
    handler: async (ctx) => {
      await svc(ctx, async (tx) => {
        const t = await lockTicket(tx, ctx.params.ticketId!, ctx.org.id);
        if (t.status === 'closed') throw fail(409, 'TICKET_CLOSED');
        await addMessage(tx, t, ctx.userId, 'customer', ctx.body.body);
        await tx.query(`update public.support_tickets set status = 'open', resolved_at = null, last_message_at = clock_timestamp() where id = $1`, [t.id]);
      });
      return { status: 201, data: { ok: true } };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${T}/:ticketId/close`,
    summary: 'Close a ticket',
    tag: 'Support',
    permission: 'support.manage',
    responses: { 200: 'Closed' },
    handler: async (ctx) => {
      await svc(ctx, async (tx) => {
        const t = await lockTicket(tx, ctx.params.ticketId!, ctx.org.id);
        if (t.status !== 'closed') {
          await tx.query(`update public.support_tickets set status = 'closed', resolved_at = coalesce(resolved_at, now()) where id = $1`, [t.id]);
          await audit(tx, t.organization_id, 'support.ticket_closed', t.id, {});
        }
      });
      return { data: { ok: true } };
    },
  }),

  // ---------------------------------------------------------------- VoxLead staff
  defineRoute({
    method: 'get',
    path: A,
    summary: 'Support inbox: tickets across all organizations (priority support first)',
    tag: 'Superadmin: support',
    superadmin: true,
    query: adminTicketListQuerySchema,
    responses: { 200: 'SupportTicketDTO[]' },
    handler: async (ctx) => {
      const { rows } = await svc(ctx, (tx) =>
        tx.query<Row>(
          `${TICKET_SELECT} where ($1::text is null or t.status = $1) and ($2::uuid is null or t.organization_id = $2)
            order by (t.status in ('open', 'pending')) desc, t.priority_support desc,
                     array_position(array['urgent', 'high', 'normal', 'low'], t.priority), t.last_message_at limit 300`,
          [ctx.query.status ?? null, ctx.query.organizationId ?? null],
        ),
      );
      return { data: rows.map((r) => toTicket(r, true)) };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${A}/:ticketId`,
    summary: 'A ticket with every message, including internal notes',
    tag: 'Superadmin: support',
    superadmin: true,
    responses: { 200: 'SupportTicketDetailDTO' },
    handler: async (ctx) => {
      const data = await svc(ctx, async (tx) => {
        const r = (await tx.query<Row>(`${TICKET_SELECT} where t.id = $1`, [ctx.params.ticketId])).rows[0];
        if (!r) throw fail(404, 'TICKET_NOT_FOUND');
        return { ...toTicket(r, true), messages: await messagesOf(tx, r.id, true) } satisfies SupportTicketDetailDTO;
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${A}/:ticketId/messages`,
    summary: 'Reply as AI Call Sathi Support, or add an internal note',
    tag: 'Superadmin: support',
    superadmin: true,
    body: adminTicketReplySchema,
    responses: { 201: 'Created' },
    handler: async (ctx) => {
      await svc(ctx, async (tx) => {
        const t = await lockTicket(tx, ctx.params.ticketId!);
        await addMessage(tx, t, ctx.userId, 'staff', ctx.body.body, ctx.body.internal);
        if (!ctx.body.internal) {
          await tx.query(
            `update public.support_tickets set status = case when status in ('open', 'closed') then 'pending' else status end,
                    resolved_at = case when status = 'closed' then null else resolved_at end, last_message_at = clock_timestamp(),
                    assigned_to = coalesce(assigned_to, $2) where id = $1`,
            [t.id, ctx.userId],
          );
        }
      });
      return { status: 201, data: { ok: true } };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${A}/:ticketId`,
    summary: 'Change status, priority or assignee (assignees must be AI Call Sathi staff)',
    tag: 'Superadmin: support',
    superadmin: true,
    body: adminTicketUpdateSchema,
    responses: { 200: 'SupportTicketDTO' },
    handler: async (ctx) => {
      const b = ctx.body;
      const data = await svc(ctx, async (tx) => {
        const t = await lockTicket(tx, ctx.params.ticketId!);
        if (b.assignedTo && !(await tx.query(`select 1 from public.platform_admins where user_id = $1`, [b.assignedTo])).rows.length) throw fail(422, 'ASSIGNEE_NOT_STAFF');
        await tx.query(
          `update public.support_tickets set status = coalesce($2, status), priority = coalesce($3, priority),
                  assigned_to = case when $4::boolean then $5::uuid else assigned_to end,
                  resolved_at = case when coalesce($2, status) in ('resolved', 'closed') then coalesce(resolved_at, now()) else null end
            where id = $1`,
          [t.id, b.status ?? null, b.priority ?? null, b.assignedTo !== undefined, b.assignedTo ?? null],
        );
        await audit(tx, t.organization_id, 'support.ticket_updated', t.id, { fields: Object.keys(b) });
        return toTicket((await tx.query<Row>(`${TICKET_SELECT} where t.id = $1`, [t.id])).rows[0]!, true);
      });
      return { data };
    },
  }),
];
