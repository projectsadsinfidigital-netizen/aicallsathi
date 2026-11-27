/**
 * Background job definitions. Phase 1 ships only the queue plumbing and a
 * `system.ping` job used to verify Redis/BullMQ connectivity. Real jobs
 * (campaign dialing, webhooks, retries, workflow steps) arrive in later phases.
 */
export const QUEUES = { system: 'voxlead-system' } as const;

export type SystemJob = { name: 'system.ping'; data: { requestedAt: string } };

export async function processSystemJob(job: SystemJob): Promise<{ ok: true; latencyMs: number }> {
  switch (job.name) {
    case 'system.ping':
      return { ok: true, latencyMs: Math.max(0, Date.now() - Date.parse(job.data.requestedAt)) };
    default: {
      const unknown: never = job.name;
      throw new Error(`Unknown system job: ${String(unknown)}`);
    }
  }
}
