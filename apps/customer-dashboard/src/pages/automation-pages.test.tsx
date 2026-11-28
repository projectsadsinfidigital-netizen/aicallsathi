import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CampaignDTO, MembershipDTO, PermissionKey, WorkflowDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { CampaignsPage } from './campaigns/CampaignsPage';
import { WorkflowEditorPage } from './workflows/WorkflowsPage';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active', countryCode: 'IN', defaultTimezone: 'Asia/Kolkata' } } as unknown as MembershipDTO,
  }),
}));

const stats = { pending: 2, in_progress: 0, retry_wait: 1, completed: 3, failed: 0, skipped: 1, stopped: 0, total: 7, calls: 5 };
const campaign = {
  id: 'c1', name: 'Spring push', description: null, agent: { id: 'a1', name: 'Site bot' }, providerAccountId: 'acc', fromNumber: { id: 'n1', e164: '+15550100001' }, environment: 'mock',
  countryCode: 'IN', timezone: 'Asia/Kolkata', windowStart: '09:00', windowEnd: '21:00', windowDays: [1, 2, 3, 4, 5, 6], maxAttempts: 3, retryDelayMinutes: 240, retryOn: ['no_answer'],
  concurrency: 1, status: 'running', startAt: null, startedAt: null, stoppedAt: null, stopReason: null, stats, createdAt: '',
} as CampaignDTO;
const workflow: WorkflowDTO = {
  id: 'w1', name: 'New lead', description: null, status: 'draft', triggerType: 'lead.created', draftDefinition: { steps: [] }, currentVersion: null, hasUnpublishedChanges: true,
  webhookUrl: null, stats: { runs: 0, failed: 0, lastRunAt: null }, createdAt: '', updatedAt: '',
};

const sent: Array<{ method: string; path: string; body: unknown }> = [];
beforeEach(() => {
  permissions = ['campaigns.manage', 'calls.read', 'workflows.manage', 'leads.read'];
  sent.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body ?? '{}'));
      sent.push({ method: init.method, path, body });
      if (path === '/workflows/w1') return json({ ...workflow, draftDefinition: body.definition });
      return json(null);
    }
    if (path === '/campaigns') return json([campaign]);
    if (path === '/workflows/w1') return json(workflow);
    if (path === '/workflows/w1/executions') return json([]);
    if (path === '/crm/config') return json({ stages: [{ id: 's1', key: 'new', name: 'New' }], tags: [{ id: 't1', name: 'VIP' }], sources: [], customFields: [], scoringRules: [] });
    if (path === '/members' || path === '/calendars') return json([]);
    if (path === '/calls/options') return json({ agents: [], lines: [] });
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('CampaignsPage', () => {
  it('lists campaigns with progress and offers an emergency stop', async () => {
    renderRoutes([{ path: '/o/:orgId/campaigns', element: <CampaignsPage /> }], '/o/org-1/campaigns');
    expect(await screen.findByText('Spring push')).toBeInTheDocument();
    expect(screen.getByText('4/7 done · 5 calls')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Emergency stop/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop everything' }));
    expect(sent.some((s) => s.path === '/campaigns/emergency-stop')).toBe(true);
  });
});

describe('WorkflowEditorPage', () => {
  it('builds steps and saves the draft', async () => {
    renderRoutes([{ path: '/o/:orgId/workflows/:workflowId', element: <WorkflowEditorPage /> }], '/o/org-1/workflows/w1');
    await screen.findByText(/Trigger: New lead/);
    await userEvent.click(screen.getByRole('button', { name: /Action/ }));
    await userEvent.selectOptions(screen.getByLabelText('Action'), 'add_tag');
    await screen.findByRole('option', { name: 'VIP' });
    await userEvent.selectOptions(screen.getByLabelText('Choose tag'), 't1');
    await userEvent.click(screen.getByRole('button', { name: /Delay/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await vi.waitFor(() => expect(sent.length).toBe(1));
    const steps = (sent[0]!.body as { definition: { steps: Array<Record<string, unknown>> } }).definition.steps;
    expect(steps).toMatchObject([{ type: 'action', action: 'add_tag', params: { tagId: 't1' } }, { type: 'delay', minutes: 60 }]);
  });
});
