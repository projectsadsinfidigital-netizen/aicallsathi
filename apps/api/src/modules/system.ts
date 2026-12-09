/**
 * Superadmin → System: health of this API instance (requests, latency, recent
 * server errors, scheduler and retention jobs), database checks, work backlog
 * and pilot-readiness checks. Configuration only: secret values are never returned.
 */
import { withServiceContext } from '@voxlead/database';
import type { SystemStatusDTO } from '@voxlead/shared-types';
import { defineRoute } from '../http/route.js';
import { Metrics } from '../monitoring/metrics.js';
import { configChecks, databaseChecks } from '../monitoring/readiness.js';
import { runRetention } from '../monitoring/retention.js';
import type { Scheduler } from '../automation/scheduler.js';

type Row = Record<string, any>;
const TAG = 'Superadmin: system';

export const systemRoutes = [
  defineRoute({
    method: 'get',
    path: '/admin/system',
    summary: 'System health: this API instance, database, backlog and pilot-readiness checks',
    tag: TAG,
    superadmin: true,
    responses: { 200: 'SystemStatusDTO' },
    handler: async ({ deps, req }) => {
      const metrics = deps.metrics ?? new Metrics();
      const scheduler = req.app.locals.scheduler as Scheduler | undefined;
      const started = Date.now();
      let database: SystemStatusDTO['database'];
      let backlog: SystemStatusDTO['backlog'] = null;
      let checks = configChecks(deps.config, { schedulerEnabled: !!scheduler?.enabled });
      try {
        const out = await withServiceContext(deps.db, { requestId: req.requestId }, async (tx) => {
          await tx.query('select 1');
          const latencyMs = Date.now() - started;
          const b = (
            await tx.query<Row>(
              `select (select count(*) from public.automation_events where processed_at is null)::int as pending_events,
                      (select count(*) from public.automation_events where processed_at is null and created_at < now() - interval '10 minutes')::int as stale_events,
                      (select count(*) from public.workflow_executions where status in ('running', 'waiting') and resume_at < now() - interval '10 minutes')::int as overdue_executions,
                      (select count(*) from public.workflow_executions where status = 'failed' and updated_at >= now() - interval '24 hours')::int as failed_executions,
                      (select count(*) from public.calls where status in ('queued', 'initiated', 'ringing', 'in_progress'))::int as active_calls,
                      (select count(*) from public.calls where status = 'failed' and created_at >= now() - interval '24 hours')::int as failed_calls,
                      (select count(*) from public.messages where status = 'failed' and created_at >= now() - interval '24 hours')::int as failed_messages`,
            )
          ).rows[0]!;
          const tables = (
            await tx.query<Row>(
              `select c.relname as name, pg_total_relation_size(c.oid)::bigint as bytes, c.reltuples::bigint as approx_rows
                 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and c.relkind = 'r'
                order by pg_total_relation_size(c.oid) desc limit 10`,
            )
          ).rows;
          const size = (await tx.query<Row>(`select pg_database_size(current_database())::bigint as bytes`)).rows[0]!;
          return { latencyMs, b, tables, size, dbChecks: await databaseChecks(tx) };
        });
        database = {
          ok: true,
          latencyMs: out.latencyMs,
          sizeBytes: Number(out.size.bytes),
          largestTables: out.tables.map((t) => ({ name: t.name, bytes: Number(t.bytes), approxRows: Math.max(0, Number(t.approx_rows)) })),
        };
        backlog = {
          pendingAutomationEvents: out.b.pending_events,
          staleAutomationEvents: out.b.stale_events,
          overdueWorkflowExecutions: out.b.overdue_executions,
          failedWorkflowExecutions24h: out.b.failed_executions,
          activeCalls: out.b.active_calls,
          failedCalls24h: out.b.failed_calls,
          failedMessages24h: out.b.failed_messages,
        };
        checks = [...checks, ...out.dbChecks];
      } catch (error) {
        deps.logger.warn({ err: error }, 'system status: database check failed');
        database = { ok: false, latencyMs: null, sizeBytes: null, largestTables: [] };
      }
      const mem = process.memoryUsage();
      const snap = metrics.snapshot();
      const data: SystemStatusDTO = {
        instance: {
          version: deps.config.appVersion ?? null,
          nodeEnv: deps.config.nodeEnv,
          nodeVersion: process.version,
          startedAt: snap.startedAt,
          uptimeSeconds: snap.uptimeSeconds,
          memory: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed },
        },
        requests: snap.requests,
        recentErrors: snap.recentErrors,
        jobs: snap.jobs,
        database,
        backlog,
        checks,
      };
      return { data };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/admin/system/retention/run',
    summary: 'Run the data-retention job now (deletes expired operational rows only)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    responses: { 200: 'Deleted row counts' },
    handler: async ({ deps }) => {
      const run = () => runRetention(deps);
      const deleted = deps.metrics ? await deps.metrics.track('retention', run) : await run();
      deps.logger.info({ deleted }, 'data retention run (manual)');
      return { data: { deleted } };
    },
  }),
];
