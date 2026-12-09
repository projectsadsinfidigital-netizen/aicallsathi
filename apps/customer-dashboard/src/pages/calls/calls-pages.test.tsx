import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CallDTO, MembershipDTO, PermissionKey } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { CallDetailPage, StartCallButton } from './calls';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active' } } as unknown as MembershipDTO,
  }),
}));

const call: CallDTO = {
  id: 'call-1', direction: 'outbound', status: 'in_progress', disposition: null, environment: 'mock', provider: 'mock',
  lead: { id: 'lead-1', name: 'Priya' }, agent: { id: 'a1', name: 'Site bot' }, fromNumber: '+15550100001', toNumber: '+919876500001',
  durationSeconds: null, summary: null, createdAt: '2026-11-28T00:00:00Z', endedAt: null, agentVersion: 1, providerAccountId: 'acc', providerCallId: null,
  accountOwnershipMode: 'customer_owned', consentReference: 'manual_attestation', extraction: null, recordingRef: null, failureReason: null,
  startedAt: null, answeredAt: null, initiatedBy: null, events: [],
  transcript: [{ role: 'agent', text: "Hello! I'm an AI assistant calling on behalf of Acme.", at: '' }],
};

const posts: Array<{ path: string; body: unknown }> = [];
beforeEach(() => {
  permissions = ['calls.read', 'calls.make', 'leads.read'];
  posts.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1/calls', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path === '') return json(call);
      if (path === '/call-1/simulate') return json({ ...call, transcript: [...call.transcript, { role: 'caller', text: body.text, at: '' }] });
    }
    if (path === '/options') {
      return json({ agents: [{ id: 'a1', name: 'Site bot', version: 1, language: 'en-IN' }], lines: [{ accountId: 'acc', accountName: 'AI Call Sathi Simulator', provider: 'mock', environment: 'mock', numberId: 'n1', e164: '+15550100001', friendlyName: null }] });
    }
    if (path === '/call-1') return json(call);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('StartCallButton', () => {
  it('requires consent before starting and then opens the call', async () => {
    const { router } = renderRoutes(
      [
        { path: '/o/:orgId/leads/:leadId', element: <StartCallButton orgId="org-1" leadId="lead-1" /> },
        { path: '/o/:orgId/calls/:callId', element: <p>Call page</p> },
      ],
      '/o/org-1/leads/lead-1',
    );
    await userEvent.click(screen.getByRole('button', { name: /Call/ }));
    const dialog = await screen.findByRole('dialog');
    await screen.findByRole('option', { name: /Site bot/ });
    await userEvent.selectOptions(within(dialog).getByLabelText('AI agent'), 'a1');
    await userEvent.selectOptions(within(dialog).getByLabelText('Call from'), 'n1');
    const start = within(dialog).getByRole('button', { name: 'Start call' });
    expect(start).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(start);
    await screen.findByText('Call page');
    expect(posts[0]).toEqual({ path: '', body: { leadId: 'lead-1', agentId: 'a1', providerAccountId: 'acc', fromNumberId: 'n1', consentConfirmed: true } });
    expect(router.state.location.pathname).toBe('/o/org-1/calls/call-1');
  });
});

describe('CallDetailPage', () => {
  it('shows a simulated call and lets you reply as the lead', async () => {
    renderRoutes([{ path: '/o/:orgId/calls/:callId', element: <CallDetailPage /> }], '/o/org-1/calls/call-1');
    expect(await screen.findByText(/SIMULATED call/)).toBeInTheDocument();
    expect(screen.getByText(/AI assistant calling on behalf of Acme/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('What the lead says'), 'Yes, tell me more');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Yes, tell me more')).toBeInTheDocument();
  });
});
