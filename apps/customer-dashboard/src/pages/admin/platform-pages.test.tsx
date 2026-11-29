import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MembershipDTO, PermissionKey, ReportDTO, SupportTicketDetailDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { ReportsPage } from '../reports/ReportsPage';
import { SupportPage } from '../support/SupportPage';
import { AdminOrganizationDetailPage, AdminShell, AdminSupportPage } from './AdminConsole';

let permissions: PermissionKey[] = [];
let superadmin = true;
vi.mock('@/hooks/use-me', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-me')>();
  return {
    ...actual,
    useMe: () => ({ isLoading: false, error: null, data: { isSuperadmin: superadmin, memberships: [], profile: { id: 'u1', email: 'staff@voxlead.test' } }, refetch: () => {} }),
    useCurrentMembership: () => ({
      orgId: 'org-1',
      membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active', countryCode: 'IN', defaultTimezone: 'Asia/Kolkata' } } as unknown as MembershipDTO,
    }),
  };
});

const report: ReportDTO = {
  days: 30,
  leads: { total: 12, won: 3, lost: 1, bySource: [{ source: 'Website', leads: 8, won: 2 }], byStage: [{ stage: 'New', kind: 'open', leads: 8 }] },
  calls: { total: 20, connected: 15, totalMinutes: 61, byStatus: [], byOutcome: [{ outcome: 'interested', calls: 6 }], byAgent: [{ agentId: 'a1', name: 'Site visit bot', calls: 20, connected: 15, avgSeconds: 125 }] },
  campaigns: [],
  messages: { byChannel: [{ channel: 'sms', outbound: 4, inbound: 2, failed: 1 }] },
  appointments: { booked: 5, cancelled: 1 },
};
const ticket = (over: Partial<SupportTicketDetailDTO> = {}): SupportTicketDetailDTO => ({
  id: 't1', number: 1001, organization: { id: 'org-1', name: 'Acme' }, subject: 'Calls not starting', category: 'bug', priority: 'normal', status: 'pending', prioritySupport: true,
  createdBy: { id: 'u2', name: 'Asha' }, assignedTo: null, lastMessageAt: '2026-11-30T10:00:00Z', resolvedAt: null, createdAt: '2026-11-30T09:00:00Z',
  messages: [
    { id: 'm1', authorType: 'customer', authorName: 'Asha', body: 'Campaign stuck.', internal: false, createdAt: '2026-11-30T09:00:00Z' },
    { id: 'm2', authorType: 'staff', authorName: 'Nina', body: 'Trial account', internal: true, createdAt: '2026-11-30T09:30:00Z' },
  ],
  ...over,
});

const sent: Array<{ path: string; body: unknown }> = [];
beforeEach(() => {
  permissions = ['reports.read', 'support.manage'];
  superadmin = true;
  sent.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/v1', '').replace('/organizations/org-1', '');
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      sent.push({ path, body: JSON.parse(String(init.body ?? '{}')) });
      return json({ ok: true });
    }
    if (path === '/reports') return json({ ...report, days: Number(url.searchParams.get('days')) });
    if (path === '/support/tickets') return json([ticket()]);
    if (path === '/support/tickets/t1') return json(ticket({ messages: [ticket().messages[0]!] }));
    if (path === '/admin/support/tickets') return json([ticket({ status: 'open' })]);
    if (path === '/admin/support/tickets/t1') return json(ticket({ status: 'open' }));
    if (path === '/admin/organizations/o1')
      return json({ id: 'o1', name: 'Acme', slug: 'acme', status: 'active', countryCode: 'IN', createdAt: '2026-11-01T00:00:00Z', suspendedAt: null, suspendedReason: null, plan: 'Business', subscriptionStatus: 'active', members: 2, leads: 5, owner: { id: 'u2', email: 'owner@acme.test', name: null }, memberList: [], usageLast30Days: { calls: 1, callMinutes: 2, messages: 3, leads: 4 }, integrations: [], recentAudit: [] });
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('ReportsPage', () => {
  it('shows totals and tables, and changes the period', async () => {
    renderRoutes([{ path: '/o/:orgId/reports', element: <ReportsPage /> }], '/o/org-1/reports');
    expect(await screen.findByText('61 min')).toBeInTheDocument();
    expect(screen.getByText('75% connected')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Leads by source' })).toHaveTextContent('Website8225%');
    expect(screen.getByText('2m 5s')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Period'), '7');
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('days=7'))).toBe(true));
  });

  it('is restricted without reports.read', async () => {
    permissions = [];
    renderRoutes([{ path: '/o/:orgId/reports', element: <ReportsPage /> }], '/o/org-1/reports');
    expect(await screen.findByText('Reports are restricted')).toBeInTheDocument();
  });
});

describe('SupportPage', () => {
  it('lists tickets and replies', async () => {
    renderRoutes([{ path: '/o/:orgId/support', element: <SupportPage /> }], '/o/org-1/support');
    expect(await screen.findByText('Campaign stuck.')).toBeInTheDocument();
    expect(screen.getAllByText('Waiting for you').length).toBeGreaterThan(0);
    await userEvent.type(screen.getByLabelText('Reply'), 'Still broken');
    await userEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await vi.waitFor(() => expect(sent[0]).toEqual({ path: '/support/tickets/t1/messages', body: { body: 'Still broken' } }));
  });

  it('opens a new ticket', async () => {
    renderRoutes([{ path: '/o/:orgId/support', element: <SupportPage /> }], '/o/org-1/support');
    await userEvent.click(await screen.findByRole('button', { name: /New ticket/ }));
    expect(screen.getByText(/Never include passwords/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Subject'), 'Billing question');
    await userEvent.type(screen.getByLabelText('How can we help?'), 'Need a GST invoice.');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'billing');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ path: '/support/tickets', body: { subject: 'Billing question', category: 'billing', priority: 'normal' } }));
  });
});

describe('Superadmin console', () => {
  const adminRoutes = (child: { path: string; element: React.ReactNode }) => [{ path: '/admin', element: <AdminShell />, children: [child] }];

  it('blocks non-staff', async () => {
    superadmin = false;
    renderRoutes(adminRoutes({ path: 'support', element: <AdminSupportPage /> }), '/admin/support');
    expect(await screen.findByText('Superadmins only')).toBeInTheDocument();
  });

  it('support inbox shows internal notes and sends them as internal', async () => {
    renderRoutes(adminRoutes({ path: 'support', element: <AdminSupportPage /> }), '/admin/support');
    expect(await screen.findByText('Trial account')).toBeInTheDocument();
    expect(screen.getByText('internal note')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/Internal note/));
    await userEvent.type(screen.getByLabelText('Staff reply'), 'Checked logs');
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await vi.waitFor(() => expect(sent[0]).toEqual({ path: '/admin/support/tickets/t1/messages', body: { body: 'Checked logs', internal: true } }));
  });

  it('suspends an organization with a reason', async () => {
    renderRoutes(adminRoutes({ path: 'organizations/:organizationId', element: <AdminOrganizationDetailPage /> }), '/admin/organizations/o1');
    await userEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    const confirm = screen.getAllByRole('button', { name: 'Suspend' }).at(-1)!;
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Reason'), 'Payment dispute');
    await userEvent.click(confirm);
    await vi.waitFor(() => expect(sent[0]).toEqual({ path: '/admin/organizations/o1/suspend', body: { reason: 'Payment dispute' } }));
  });
});
