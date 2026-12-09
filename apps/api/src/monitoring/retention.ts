/**
 * Data retention for high-volume operational tables. Deletes in bounded batches so
 * a run never holds long locks. Audit logs, consent/compliance records, payment
 * events, calls, messages and demo-call consent records are NEVER deleted here.
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { AppDeps } from '../types.js';

export interface RetentionPolicy {
  /** Public API request log (developer console). */
  apiRequestLogDays: number;
  /** Workflow trigger outbox rows that were already processed. */
  processedAutomationEventDays: number;
  /** Raw website analytics events. */
  websiteEventDays: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = { apiRequestLogDays: 30, processedAutomationEventDays: 30, websiteEventDays: 395 };

const BATCH = 5000;
const MAX_BATCHES = 20;

async function purge(tx: Queryable, table: string, condition: string, days: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { rows } = await tx.query<{ n: number }>(
      `with gone as (delete from public.${table} where ctid in (select ctid from public.${table} where ${condition} limit ${BATCH}) returning 1)
       select count(*)::int as n from gone`,
      [days],
    );
    const n = rows[0]?.n ?? 0;
    total += n;
    if (n < BATCH) break;
  }
  return total;
}

export async function runRetention(deps: AppDeps, policy: RetentionPolicy = deps.config.retention ?? DEFAULT_RETENTION) {
  const meta = { requestId: 'retention-job' };
  const apiRequestLogs = await withServiceContext(deps.db, meta, (tx) =>
    purge(tx, 'api_request_logs', `created_at < now() - make_interval(days => $1)`, policy.apiRequestLogDays),
  );
  const automationEvents = await withServiceContext(deps.db, meta, (tx) =>
    purge(tx, 'automation_events', `processed_at is not null and processed_at < now() - make_interval(days => $1)`, policy.processedAutomationEventDays),
  );
  const websiteEvents = await withServiceContext(deps.db, meta, (tx) =>
    purge(tx, 'website_events', `occurred_at < now() - make_interval(days => $1)`, policy.websiteEventDays),
  );
  return { apiRequestLogs, automationEvents, websiteEvents };
}
