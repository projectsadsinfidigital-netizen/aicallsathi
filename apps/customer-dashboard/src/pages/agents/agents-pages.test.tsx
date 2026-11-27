import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgentSummaryDTO, MembershipDTO, PermissionKey, TestRunDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { AgentsPage } from './AgentsPage';
import { TestChatDialog } from './TestChat';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active' } } as unknown as MembershipDTO,
  }),
}));

const agents: AgentSummaryDTO[] = [
  { id: 'a1', name: 'Site visit bot', description: null, industry: 'Real estate', purpose: 'Book site visits', status: 'published', templateKey: 'real_estate', currentVersion: 2, hasUnpublishedChanges: true, updatedAt: '2026-11-27T00:00:00Z', createdAt: '2026-11-27T00:00:00Z' },
];

const run = (extra: Partial<TestRunDTO> = {}): TestRunDTO => ({
  id: 'r1',
  agentId: 'a1',
  version: null,
  engine: 'mock',
  status: 'active',
  appliedLeadId: null,
  createdAt: '',
  endedAt: null,
  transcript: [{ role: 'agent', text: "Hello! I'm an AI assistant calling on behalf of Acme.", at: '', basis: 'greeting+disclosures' }],
  extraction: {
    intent: 'unknown', budget: null, location: null, requirements: null, timeline: 'unknown', objections: [], appointmentInterest: null,
    qualificationAnswers: {}, callbackTime: null, nextAction: 'nurture', leadTemperature: 'cold', summary: 'Caller spoke with the agent.', unansweredQuestions: [], handoffRequested: false,
  },
  ...extra,
});

const posts: Array<{ path: string; body: unknown }> = [];
beforeEach(() => {
  permissions = ['agents.read', 'agents.manage', 'agents.publish'];
  posts.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1/agents', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'));
      posts.push({ path, body });
      if (path === '/a1/test-runs') return json(run());
      if (path === '/a1/test-runs/r1/messages') {
        return json(run({ transcript: [...run().transcript, { role: 'caller', text: body.text, at: '' }, { role: 'agent', text: "I don't have that information right now.", at: '', basis: 'guardrail:no_approved_answer' }] }));
      }
    }
    if (path === '') return json(agents);
    if (path === '/templates') return json([]);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('AgentsPage', () => {
  it('lists agents with version and unpublished-change badges', async () => {
    renderRoutes([{ path: '/o/:orgId/agents', element: <AgentsPage /> }], '/o/org-1/agents');
    expect(await screen.findByText('Site visit bot')).toBeInTheDocument();
    expect(screen.getByText('Published v2')).toBeInTheDocument();
    expect(screen.getByText('Unpublished changes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New agent/ })).toBeInTheDocument();
  });

  it('hides creation from read-only members', async () => {
    permissions = ['agents.read'];
    renderRoutes([{ path: '/o/:orgId/agents', element: <AgentsPage /> }], '/o/org-1/agents');
    await screen.findByText('Site visit bot');
    expect(screen.queryByRole('button', { name: /New agent/ })).not.toBeInTheDocument();
  });
});

describe('TestChatDialog', () => {
  it('unmounts cleanly when scrollIntoView returns a Promise (newer Chrome)', async () => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = (() => Promise.resolve()) as never;
    try {
      const { unmount } = renderRoutes(
        [{ path: '/o/:orgId/agents/:agentId', element: <TestChatDialog orgId="org-1" agentId="a1" target="draft" open onOpenChange={() => {}} /> }],
        '/o/org-1/agents/a1',
      );
      await screen.findByText(/AI assistant calling on behalf of Acme/);
      expect(() => unmount()).not.toThrow();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('starts a simulated run, shows the disclosure, and sends caller messages', async () => {
    renderRoutes([{ path: '/o/:orgId/agents/:agentId', element: <TestChatDialog orgId="org-1" agentId="a1" target="draft" open onOpenChange={() => {}} /> }], '/o/org-1/agents/a1');
    expect(await screen.findByText(/AI assistant calling on behalf of Acme/)).toBeInTheDocument();
    expect(screen.getByText(/SIMULATED, rule-based conversation/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Caller message'), 'What is the price?');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText("I don't have that information right now.")).toBeInTheDocument();
    expect(posts).toContainEqual({ path: '/a1/test-runs/r1/messages', body: { text: 'What is the price?' } });
  });
});
