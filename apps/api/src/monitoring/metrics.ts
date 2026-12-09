/**
 * In-process metrics for the Superadmin System page and logs. Per API instance,
 * reset on restart; no request bodies, query strings, IPs or user ids are kept.
 */
import type { RequestHandler } from 'express';

const LATENCY_SAMPLES = 2000;
const RECENT_ERRORS = 25;

export interface RecentError {
  at: string;
  method: string;
  /** Route pattern when known (e.g. /organizations/:orgId/leads), never the query string. */
  path: string;
  status: number;
  requestId: string;
}

export interface JobStatus {
  runs: number;
  failures: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastDurationMs: number | null;
  lastError: string | null;
  lastResult: Record<string, number> | null;
}

const emptyJob = (): JobStatus => ({ runs: 0, failures: 0, lastRunAt: null, lastSuccessAt: null, lastDurationMs: null, lastError: null, lastResult: null });

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

export class Metrics {
  readonly startedAt = new Date();
  private total = 0;
  private byClass: Record<'2xx' | '3xx' | '4xx' | '5xx', number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  private rateLimited = 0;
  private latencies: number[] = [];
  private latencyIdx = 0;
  private errors: RecentError[] = [];
  readonly jobs: Record<'scheduler' | 'retention', JobStatus> = { scheduler: emptyJob(), retention: emptyJob() };

  recordRequest(method: string, path: string, status: number, durationMs: number, requestId: string) {
    this.total++;
    const cls = status >= 500 ? '5xx' : status >= 400 ? '4xx' : status >= 300 ? '3xx' : '2xx';
    this.byClass[cls]++;
    if (status === 429) this.rateLimited++;
    if (this.latencies.length < LATENCY_SAMPLES) this.latencies.push(durationMs);
    else this.latencies[this.latencyIdx++ % LATENCY_SAMPLES] = durationMs;
    if (status >= 500) {
      this.errors.unshift({ at: new Date().toISOString(), method, path, status, requestId });
      if (this.errors.length > RECENT_ERRORS) this.errors.pop();
    }
  }

  /** Wraps a job run: records timing, result and failures. Rethrows errors. */
  async track<T extends Record<string, number>>(job: keyof Metrics['jobs'], fn: () => Promise<T>): Promise<T> {
    const s = this.jobs[job];
    const started = Date.now();
    s.runs++;
    s.lastRunAt = new Date(started).toISOString();
    try {
      const result = await fn();
      s.lastSuccessAt = new Date().toISOString();
      s.lastResult = result;
      s.lastError = null;
      return result;
    } catch (error) {
      s.failures++;
      s.lastError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      throw error;
    } finally {
      s.lastDurationMs = Date.now() - started;
    }
  }

  snapshot() {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    return {
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.round((Date.now() - this.startedAt.getTime()) / 1000),
      requests: {
        total: this.total,
        byClass: { ...this.byClass },
        rateLimited: this.rateLimited,
        latencyMs: { p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), samples: sorted.length },
      },
      recentErrors: [...this.errors],
      jobs: { scheduler: { ...this.jobs.scheduler }, retention: { ...this.jobs.retention } },
    };
  }
}

/** Records every API request when the response finishes (health probes excluded). */
export function metricsMiddleware(metrics: Metrics, basePath: string): RequestHandler {
  return (req, res, next) => {
    if (req.path.startsWith(`${basePath}/health`)) return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      // req.route is set for matched routes; fall back to the path without query.
      const pattern = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
      metrics.recordRequest(req.method, String(pattern).slice(0, 200), res.statusCode, Math.round(ms * 10) / 10, req.requestId);
    });
    next();
  };
}
