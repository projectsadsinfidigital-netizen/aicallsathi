import { withServiceContext, type Database } from '@voxlead/database';

/**
 * Background job definitions.
 *  - system.ping: verifies Redis/BullMQ connectivity.
 *  - billing.sweep: materializes time-based subscription changes (trial ended,
 *    grace period over, cancellation reached period end). Access is already
 *    computed from timestamps in the database, so this job only keeps statuses,
 *    lifecycle history and reports accurate; it never deletes customer data.
 */
export const QUEUES = { system: 'voxlead-system' } as const;

/** How often the billing sweep runs. */
export const BILLING_SWEEP_EVERY_MS = 15 * 60 * 1000;

export type SystemJob =
  | { name: 'system.ping'; data: { requestedAt: string } }
  | { name: 'billing.sweep'; data: Record<string, never> };

export interface JobContext {
  /** Required for database jobs (absent when DATABASE_URL is not configured). */
  db?: Database;
}

export async function processSystemJob(job: SystemJob, ctx: JobContext = {}): Promise<Record<string, unknown>> {
  switch (job.name) {
    case 'system.ping':
      return { ok: true, latencyMs: Math.max(0, Date.now() - Date.parse(job.data.requestedAt)) };
    case 'billing.sweep': {
      if (!ctx.db) throw new Error('billing.sweep requires DATABASE_URL');
      const { rows } = await withServiceContext(ctx.db, { requestId: 'worker:billing.sweep' }, (tx) =>
        tx.query<{ n: number }>('select app.billing_sweep() as n'),
      );
      return { ok: true, transitioned: Number(rows[0]?.n ?? 0) };
    }
    default: {
      const unknown: never = job;
      throw new Error(`Unknown system job: ${String((unknown as { name: string }).name)}`);
    }
  }
}
