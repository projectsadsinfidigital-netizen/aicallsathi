/**
 * In-process scheduler (no Redis needed). Every tick: campaign dialing,
 * workflow event dispatch, and due workflow steps. All work is claimed with
 * row locks / SKIP LOCKED, so running several API instances is safe.
 */
import type { AppDeps } from '../types.js';
import { runCampaigns } from './campaigns.js';
import { dispatchEvents, runDueExecutions } from './workflows.js';

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly deps: AppDeps) {}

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
        await this.tick();
      } catch (error) {
        this.deps.logger.error({ err: error }, 'scheduler tick failed');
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
