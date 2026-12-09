import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SystemStatusDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { AdminSystemPage } from './AdminSystem';

const job = { runs: 0, failures: 0, lastRunAt: null, lastSuccessAt: null, lastDurationMs: null, lastError: null, lastResult: null };
const status: SystemStatusDTO = {
  instance: { version: 'v1.2.3', nodeEnv: 'production', nodeVersion: 'v22.0.0', startedAt: '2026-12-09T10:00:00Z', uptimeSeconds: 7260, memory: { rssBytes: 150 * 1024 ** 2, heapUsedBytes: 80 * 1024 ** 2 } },
  requests: { total: 120, byClass: { '2xx': 110, '3xx': 0, '4xx': 8, '5xx': 2 }, rateLimited: 1, latencyMs: { p50: 12, p95: 80, p99: 150, samples: 120 } },
  recentErrors: [{ at: '2026-12-09T11:00:00Z', method: 'POST', path: '/organizations/:orgId/crm/leads', status: 500, requestId: 'req-abc-123' }],
  jobs: { scheduler: { ...job, runs: 40, lastRunAt: '2026-12-09T12:00:00Z', lastResult: { dialed: 3 } }, retention: { ...job, runs: 1, failures: 1, lastRunAt: '2026-12-09T10:01:00Z', lastError: 'statement timeout' } },
  database: { ok: true, latencyMs: 4, sizeBytes: 512 * 1024 ** 2, largestTables: [{ name: 'messages', bytes: 64 * 1024 ** 2, approxRows: 120000 }] },
  backlog: { pendingAutomationEvents: 3, staleAutomationEvents: 0, overdueWorkflowExecutions: 0, failedWorkflowExecutions24h: 1, activeCalls: 2, failedCalls24h: 0, failedMessages24h: 4 },
  checks: [
    { key: 'environment', label: 'Environment', status: 'ok', detail: 'NODE_ENV=production (simulators disabled).' },
    { key: 'public_api_url', label: 'Public API URL', status: 'fail', detail: 'Not set: provider webhooks will not work.' },
    { key: 'rate_limit_store', label: 'Rate-limit store', status: 'warn', detail: 'In memory.' },
  ],
};
const sent: string[] = [];

beforeEach(() => {
  sent.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      sent.push(`${init.method} ${path}`);
      return json({ deleted: { apiRequestLogs: 5, automationEvents: 2, websiteEvents: 0 } });
    }
    if (path === '/admin/system') return json(status);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('AdminSystemPage', { timeout: 30_000 }, () => {
  it('shows health, readiness problems, jobs and recent errors; runs retention on demand', async () => {
    renderRoutes([{ path: '/admin/system', element: <AdminSystemPage /> }], '/admin/system');
    expect(await screen.findByText('Pilot readiness')).toBeInTheDocument();
    expect(screen.getByText('1 to fix')).toBeInTheDocument();
    expect(screen.getByText('Not set: provider webhooks will not work.')).toBeInTheDocument();
    expect(screen.getByText('12 / 80 / 150')).toBeInTheDocument();
    expect(screen.getByText('2h 1m')).toBeInTheDocument();
    expect(screen.getByText('statement timeout')).toBeInTheDocument();
    expect(screen.getByText(/request req-abc-123/)).toBeInTheDocument();
    expect(screen.getByText('messages')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Run retention now' }));
    await vi.waitFor(() => expect(sent).toEqual(['POST /admin/system/retention/run']));
  });
});
