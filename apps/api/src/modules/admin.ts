/**
 * Superadmin console (VoxLead platform staff only): platform stats, organizations,
 * users, suspension. Reads and writes run as the service role behind the
 * Superadmin check; every change is attributed to the Superadmin in the audit log.
 * Provider secrets and customer credentials are never returned.
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { AdminOrganizationDetailDTO, AdminOrganizationDTO, AdminUserDTO, PlatformStatsDTO } from '@voxlead/shared-types';
import { adminOrganizationsQuerySchema, adminUsersQuerySchema, suspendOrganizationSchema } from '@voxlead/validation';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const TAG = 'Superadmin: console';
const svc = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) =>
  withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });
const like = (q?: string) => (q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null);

/** Latest subscription per organization, with its plan. */
const ORG_SELECT = `
  select o.*, sub.status as sub_status, pl.name as plan_name,
         (select count(*) from public.organization_members m where m.organization_id = o.id and m.status = 'active')::int as members,
         (select count(*) from public.leads l where l.organization_id = o.id and l.deleted_at is null)::int as leads
    from public.organizations o
    left join lateral (select s.status, s.plan_id from public.subscriptions s where s.organization_id = o.id order by s.created_at desc limit 1) sub on true
    left join public.plans pl on pl.id = sub.plan_id`;

function toOrg(r: Row): AdminOrganizationDTO {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    status: r.status,
    countryCode: r.country_code,
    createdAt: iso(r.created_at)!,
    suspendedAt: iso(r.suspended_at),
    suspendedReason: r.suspended_reason,
    plan: r.plan_name ?? null,
    subscriptionStatus: r.sub_status ?? null,
    members: r.members,
    leads: r.leads,
  };
}

async function usage(tx: Queryable, orgId: string | null) {
  const p = [orgId];
  const where = `($1::uuid is null or organization_id = $1) and created_at >= now() - interval '30 days'`;
  const c = (await tx.query<Row>(`select count(*)::int as calls, coalesce(round(sum(duration_seconds) / 60.0), 0)::int as minutes from public.calls where ${where}`, p)).rows[0]!;
  const m = (await tx.query<Row>(`select count(*)::int as n from public.messages where ${where}`, p)).rows[0]!;
  const l = (await tx.query<Row>(`select count(*)::int as n from public.leads where ${where} and deleted_at is null`, p)).rows[0]!;
  return { calls: c.calls as number, callMinutes: c.minutes as number, messages: m.n as number, leads: l.n as number };
}

async function loadOrg(tx: Queryable, id: string): Promise<Row> {
  const r = (await tx.query<Row>(`${ORG_SELECT} where o.id = $1`, [id])).rows[0];
  if (!r) throw fail(404, 'ORGANIZATION_NOT_FOUND');
  return r;
}

export const adminRoutes = [
  defineRoute({
    method: 'get',
    path: '/admin/stats',
    summary: 'Platform overview: organizations, users, subscriptions, usage, support',
    tag: TAG,
    superadmin: true,
    responses: { 200: 'PlatformStatsDTO' },
    handler: async (ctx) => {
      const data = await svc(ctx, async (tx) => {
        const o = (
          await tx.query<Row>(
            `select count(*) filter (where status <> 'deleted')::int as total, count(*) filter (where status = 'active')::int as active,
                    count(*) filter (where status = 'suspended')::int as suspended,
                    count(*) filter (where status <> 'deleted' and created_at >= now() - interval '30 days')::int as recent
               from public.organizations`,
          )
        ).rows[0]!;
        const u = (await tx.query<Row>(`select count(*)::int as total, count(*) filter (where created_at >= now() - interval '30 days')::int as recent from public.profiles`)).rows[0]!;
        const subs = (await tx.query<Row>(`select status as state, count(*)::int as count from public.subscriptions group by status order by count desc`)).rows;
        const plans = (
          await tx.query<Row>(
            `select pl.name as plan, count(*)::int as active from public.subscriptions s join public.plans pl on pl.id = s.plan_id
              where s.status in ('trialing', 'active', 'past_due') group by pl.name, pl.sort_order order by pl.sort_order`,
          )
        ).rows;
        const use = await usage(tx, null);
        const web = (await tx.query<Row>(`select count(*)::int as n from public.website_form_submissions where status = 'created' and received_at >= now() - interval '30 days'`)).rows[0]!;
        const sup = (await tx.query<Row>(`select count(*)::int as open, count(*) filter (where priority_support)::int as priority from public.support_tickets where status = 'open'`)).rows[0]!;
        return {
          organizations: { total: o.total, active: o.active, suspended: o.suspended, createdLast30Days: o.recent },
          users: { total: u.total, createdLast30Days: u.recent },
          subscriptions: subs.map((s) => ({ state: s.state, count: s.count })),
          plans: plans.map((p) => ({ plan: p.plan, active: p.active })),
          usageLast30Days: { ...use, websiteLeads: web.n },
          support: { open: sup.open, openPriority: sup.priority },
        } satisfies PlatformStatsDTO;
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/admin/organizations',
    summary: 'Organizations (search by name or slug; latest 200)',
    tag: TAG,
    superadmin: true,
    query: adminOrganizationsQuerySchema,
    responses: { 200: 'AdminOrganizationDTO[]' },
    handler: async (ctx) => {
      const { rows } = await svc(ctx, (tx) =>
        tx.query<Row>(
          `${ORG_SELECT} where ($1::text is null or o.name ilike $1 or o.slug ilike $1) and ($2::text is null or o.status = $2) order by o.created_at desc limit 200`,
          [like(ctx.query.q), ctx.query.status ?? null],
        ),
      );
      return { data: rows.map(toOrg) };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/admin/organizations/:organizationId',
    summary: 'Organization detail: members, usage, integrations (no credentials), recent audit',
    tag: TAG,
    superadmin: true,
    responses: { 200: 'AdminOrganizationDetailDTO' },
    handler: async (ctx) => {
      const data = await svc(ctx, async (tx) => {
        const r = await loadOrg(tx, ctx.params.organizationId!);
        const members = (
          await tx.query<Row>(
            `select m.user_id, m.status, p.email, p.full_name, ro.key as role, ro.rank from public.organization_members m
               join public.profiles p on p.id = m.user_id join public.roles ro on ro.id = m.role_id
              where m.organization_id = $1 order by ro.rank desc, p.email`,
            [r.id],
          )
        ).rows;
        const owner = members.find((m) => m.role === 'owner' && m.status === 'active');
        const integrations = (await tx.query<Row>(`select provider, environment, status from public.provider_accounts where organization_id = $1 order by created_at`, [r.id])).rows;
        const audit = (
          await tx.query<Row>(
            `select a.action, p.email as actor_email, a.created_at from public.audit_logs a left join public.profiles p on p.id = a.actor_user_id
              where a.organization_id = $1 order by a.created_at desc limit 30`,
            [r.id],
          )
        ).rows;
        const use = await usage(tx, r.id);
        return {
          ...toOrg(r),
          owner: owner ? { id: owner.user_id, email: owner.email, name: owner.full_name } : null,
          memberList: members.map((m) => ({ userId: m.user_id, email: m.email, name: m.full_name, role: m.role, status: m.status })),
          usageLast30Days: { calls: use.calls, callMinutes: use.callMinutes, messages: use.messages, leads: use.leads },
          integrations: integrations.map((i) => ({ provider: i.provider, environment: i.environment, status: i.status })),
          recentAudit: audit.map((a) => ({ action: a.action, actorEmail: a.actor_email, createdAt: iso(a.created_at)! })),
        } satisfies AdminOrganizationDetailDTO;
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/admin/organizations/:organizationId/suspend',
    summary: 'Suspend an organization (members keep read access and support; features stop)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: suspendOrganizationSchema,
    responses: { 200: 'AdminOrganizationDTO', 409: 'Not active' },
    handler: async (ctx) => {
      const data = await svc(ctx, async (tx) => {
        const r = await loadOrg(tx, ctx.params.organizationId!);
        if (r.status !== 'active') throw fail(409, 'ORGANIZATION_NOT_ACTIVE');
        // The organizations audit trigger records organization.suspended with the actor.
        await tx.query(`update public.organizations set status = 'suspended', suspended_at = now(), suspended_reason = $2 where id = $1`, [r.id, ctx.body.reason]);
        return toOrg(await loadOrg(tx, r.id));
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/admin/organizations/:organizationId/reactivate',
    summary: 'Reactivate a suspended organization',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    responses: { 200: 'AdminOrganizationDTO', 409: 'Not suspended' },
    handler: async (ctx) => {
      const data = await svc(ctx, async (tx) => {
        const r = await loadOrg(tx, ctx.params.organizationId!);
        if (r.status !== 'suspended') throw fail(409, 'ORGANIZATION_NOT_SUSPENDED');
        await tx.query(`update public.organizations set status = 'active', suspended_at = null, suspended_reason = null where id = $1`, [r.id]);
        return toOrg(await loadOrg(tx, r.id));
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: '/admin/users',
    summary: 'Users (search by email or name; latest 200)',
    tag: TAG,
    superadmin: true,
    query: adminUsersQuerySchema,
    responses: { 200: 'AdminUserDTO[]' },
    handler: async (ctx) => {
      const { rows } = await svc(ctx, (tx) =>
        tx.query<Row>(
          `select p.id, p.email, p.full_name, p.created_at, exists (select 1 from public.platform_admins pa where pa.user_id = p.id) as is_superadmin,
                  coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'role', ro.key, 'status', m.status) order by o.name)
                              from public.organization_members m join public.organizations o on o.id = m.organization_id join public.roles ro on ro.id = m.role_id
                             where m.user_id = p.id and o.status <> 'deleted'), '[]'::jsonb) as orgs
             from public.profiles p
            where ($1::text is null or p.email ilike $1 or p.full_name ilike $1)
            order by p.created_at desc limit 200`,
          [like(ctx.query.q)],
        ),
      );
      return {
        data: rows.map((r): AdminUserDTO => ({ id: r.id, email: r.email, name: r.full_name, createdAt: iso(r.created_at)!, isSuperadmin: r.is_superadmin, organizations: r.orgs })),
      };
    },
  }),
];
