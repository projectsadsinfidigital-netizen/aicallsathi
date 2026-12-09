/**
 * In-process scheduler (no Redis needed). Every tick: campaign dialing,
 * workflow event dispatch, and due workflow steps. All work is claimed with
 * row locks / SKIP LOCKED, so running several API instances is safe.
 */
import { runRetention } from '../monitoring/retention.js';
import type { AppDeps } from '../types.js';
import { runCampaigns } from './campaigns.js';
import { dispatchEvents, runDueExecutions } from './workflows.js';

const RETENTION_EVERY_MS = 24 * 60 * 60 * 1000;

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastRetention = 0;

  constructor(private readonly deps: AppDeps) {}

  get enabled() {
    return this.timer !== null;
  }

  /** Data retention once a day (first run on the first tick after start). */
  private async maybeRunRetention() {
    if (Date.now() - this.lastRetention < RETENTION_EVERY_MS) return;
    this.lastRetention = Date.now();
    const run = () => runRetention(this.deps);
    const result = this.deps.metrics ? await this.deps.metrics.track('retention', run) : await run();
    this.deps.logger.info({ deleted: result }, 'data retention run');
  }

  /** One pass. Exposed for tests and manual triggering. */
  async tick(): Promise<{ dialed: number; blocked: number; events: number; executions: number }> {
    const campaigns = await runCampaigns(this.deps);
    let events = 0;
    let executions = 0;
    // Drain events and executions created in this pass (bounded).
    for (let i = 0; i < 5; i++) {
      const e = await dispatchEvents(this.deps);
      const x = await runDueExecutions(this.deps);
      events += e;
      executions += x;
      if (!e && !x) break;
    }
    return { ...campaigns, events, executions };
  }

  start(intervalMs: number) {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      if (this.running) return;
      this.running = true;
      try {
        const metrics = this.deps.metrics;
        await (metrics ? metrics.track('scheduler', () => this.tick()) : this.tick());
      } catch (error) {
        this.deps.logger.error({ err: error }, 'scheduler tick failed');
      }
      try {
        await this.maybeRunRetention();
      } catch (error) {
        this.deps.logger.error({ err: error }, 'data retention run failed');
      } finally {
        this.running = false;
      }
    }, intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
