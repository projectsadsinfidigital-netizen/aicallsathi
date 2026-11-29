/**
 * Organization reports: leads by source and stage, calls by status / outcome /
 * agent, campaigns, messages and appointments over the last 7, 30 or 90 days.
 * Queries run through RLS, so a report only counts what the user can already see.
 */
import type { ReportDTO } from '@voxlead/shared-types';
import { reportQuerySchema } from '@voxlead/validation';
import { defineRoute } from '../http/route.js';

type Row = Record<string, any>;

export const reportRoutes = [
  defineRoute({
    method: 'get',
    path: '/organizations/:orgId/reports',
    summary: 'Organization report: leads, calls, agents, campaigns, messages, appointments',
    tag: 'Reports',
    permission: 'reports.read',
    query: reportQuerySchema,
    responses: { 200: 'ReportDTO' },
    handler: async (ctx) => {
      const days = ctx.query.days as number;
      const p = [ctx.org.id, days];
      const since = `now() - make_interval(days => $2::int)`;
      const data = await ctx.asUser(async (tx) => {
        const q = async (sql: string) => (await tx.query<Row>(sql, p)).rows;
        const leadsBase = `from public.leads l join public.lead_stages s on s.id = l.stage_id
                           where l.organization_id = $1 and l.deleted_at is null and l.created_at >= ${since}`;
        const [leadTotals] = await q(
          `select count(*)::int as total, count(*) filter (where s.kind = 'won')::int as won, count(*) filter (where s.kind = 'lost')::int as lost ${leadsBase}`,
        );
        const bySource = await q(
          `select coalesce(src.name, 'Unknown') as source, count(*)::int as leads, count(*) filter (where s.kind = 'won')::int as won
             from public.leads l join public.lead_stages s on s.id = l.stage_id left join public.lead_sources src on src.id = l.source_id
            where l.organization_id = $1 and l.deleted_at is null and l.created_at >= ${since}
            group by 1 order by leads desc, source limit 20`,
        );
        const byStage = await q(`select s.name as stage, s.kind, count(*)::int as leads ${leadsBase} group by s.name, s.kind, s.position order by s.position`);

        const callsBase = `from public.calls c where c.organization_id = $1 and c.created_at >= ${since}`;
        const [callTotals] = await q(
          `select count(*)::int as total, count(*) filter (where c.answered_at is not null)::int as connected,
                  coalesce(round(sum(c.duration_seconds) / 60.0), 0)::int as minutes ${callsBase}`,
        );
        const byStatus = await q(`select c.status, count(*)::int as calls ${callsBase} group by c.status order by calls desc`);
        const byOutcome = await q(`select coalesce(c.disposition, 'none') as outcome, count(*)::int as calls ${callsBase} group by 1 order by calls desc limit 20`);
        const byAgent = await q(
          `select c.agent_id, coalesce(a.name, 'No agent') as name, count(*)::int as calls,
                  count(*) filter (where c.answered_at is not null)::int as connected,
                  coalesce(round(avg(c.duration_seconds) filter (where c.answered_at is not null)), 0)::int as avg_seconds
             from public.calls c left join public.agents a on a.id = c.agent_id
            where c.organization_id = $1 and c.created_at >= ${since}
            group by c.agent_id, a.name order by calls desc limit 20`,
        );
        const campaigns = await q(
          `select cp.id, cp.name, cp.status,
                  (select count(*) from public.campaign_leads cl where cl.campaign_id = cp.id)::int as leads,
                  (select count(*) from public.campaign_leads cl where cl.campaign_id = cp.id and cl.status = 'completed')::int as completed,
                  (select coalesce(sum(cl.attempts), 0) from public.campaign_leads cl where cl.campaign_id = cp.id)::int as attempts
             from public.campaigns cp
            where cp.organization_id = $1 and (cp.created_at >= ${since} or cp.status in ('running', 'paused'))
            order by cp.created_at desc limit 20`,
        );
        const byChannel = await q(
          `select m.channel, count(*) filter (where m.direction = 'outbound')::int as outbound, count(*) filter (where m.direction = 'inbound')::int as inbound,
                  count(*) filter (where m.status = 'failed')::int as failed
             from public.messages m where m.organization_id = $1 and m.created_at >= ${since} group by m.channel order by m.channel`,
        );
        const [appts] = await q(
          `select count(*) filter (where status <> 'canceled')::int as booked, count(*) filter (where status = 'canceled')::int as cancelled
             from public.appointments where organization_id = $1 and created_at >= ${since}`,
        );
        return {
          days,
          leads: {
            total: leadTotals!.total,
            won: leadTotals!.won,
            lost: leadTotals!.lost,
            bySource: bySource.map((r) => ({ source: r.source, leads: r.leads, won: r.won })),
            byStage: byStage.map((r) => ({ stage: r.stage, kind: r.kind, leads: r.leads })),
          },
          calls: {
            total: callTotals!.total,
            connected: callTotals!.connected,
            totalMinutes: callTotals!.minutes,
            byStatus: byStatus.map((r) => ({ status: r.status, calls: r.calls })),
            byOutcome: byOutcome.map((r) => ({ outcome: r.outcome, calls: r.calls })),
            byAgent: byAgent.map((r) => ({ agentId: r.agent_id, name: r.name, calls: r.calls, connected: r.connected, avgSeconds: r.avg_seconds })),
          },
          campaigns: campaigns.map((r) => ({ id: r.id, name: r.name, status: r.status, leads: r.leads, completed: r.completed, attempts: r.attempts })),
          messages: { byChannel: byChannel.map((r) => ({ channel: r.channel, outbound: r.outbound, inbound: r.inbound, failed: r.failed })) },
          appointments: { booked: appts!.booked, cancelled: appts!.cancelled },
        } satisfies ReportDTO;
      });
      return { data };
    },
  }),
];
