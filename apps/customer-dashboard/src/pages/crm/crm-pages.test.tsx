import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CrmConfigDTO, LeadPageDTO, MembershipDTO, PermissionKey } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { guessColumn } from './ImportDialog';
import { LeadsPage } from './LeadsPage';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    data: { profile: { id: 'u1' } },
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active', countryCode: 'IN' } } as unknown as MembershipDTO,
  }),
}));

const config: CrmConfigDTO = {
  stages: [
    { id: 's-new', key: 'new', name: 'New', color: '#64748b', kind: 'open', position: 10, isDefault: true, archived: false },
    { id: 's-hot', key: 'hot', name: 'Hot', color: '#f97316', kind: 'open', position: 20, isDefault: false, archived: false },
  ],
  sources: [{ id: 'src-1', key: 'manual', name: 'Manual entry', archived: false }],
  tags: [{ id: 't-1', name: 'VIP', color: '#f59e0b' }],
  customFields: [],
  scoringRules: [],
};

const page: LeadPageDTO = {
  total: 1,
  page: 1,
  pageSize: 25,
  items: [
    {
      id: 'lead-1',
      title: '3BHK in Pune',
      contact: { id: 'c1', name: 'Priya Sharma', email: 'priya@example.com', phone: '+919876543210', company: 'Acme', doNotContact: false },
      stage: { id: 's-hot', key: 'hot', name: 'Hot', color: '#f97316', kind: 'open' },
      source: null,
      assignee: { id: 'u2', name: 'Arjun Agent', email: 'a@x.test' },
      score: 85,
      tags: [{ id: 't-1', name: 'VIP', color: '#f59e0b' }],
      nextFollowUpAt: null,
      createdAt: '2026-11-27T00:00:00Z',
      updatedAt: '2026-11-27T00:00:00Z',
    },
  ],
};

const requests: Array<{ method: string; path: string; body?: unknown }> = [];

beforeEach(() => {
  permissions = ['leads.read', 'leads.view_all', 'leads.write', 'leads.assign', 'leads.delete', 'leads.import_export', 'crm.configure', 'members.read'];
  requests.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/v1/organizations/org-1', '');
    requests.push({ method: init?.method ?? 'GET', path: path + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (path === '/crm/config') return json(config);
    if (path === '/crm/leads') return json(page);
    if (path === '/members') return json([{ userId: 'u2', fullName: 'Arjun Agent', email: 'a@x.test', status: 'active' }]);
    if (path === '/crm/leads/bulk') return json({ affected: 1 });
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

const renderLeads = (path = '/o/org-1/leads') => renderRoutes([{ path: '/o/:orgId/leads', element: <LeadsPage /> }], path);

describe('LeadsPage', () => {
  it('lists leads with stage, score, tags and assignee', async () => {
    renderLeads();
    const row = (await screen.findByRole('link', { name: 'Priya Sharma' })).closest('tr')!;
    expect(within(row).getByText('Hot')).toBeInTheDocument();
    expect(within(row).getByText('85')).toBeInTheDocument();
    expect(within(row).getByText('VIP')).toBeInTheDocument();
    expect(within(row).getByText('Arjun Agent')).toBeInTheDocument();
    expect(screen.getByText('1 lead')).toBeInTheDocument();
  });

  it('sends filters to the API', async () => {
    renderLeads();
    await screen.findByText('Priya Sharma');
    await userEvent.selectOptions(screen.getByLabelText('Stage'), 's-hot');
    await userEvent.type(screen.getByLabelText('Search leads'), 'priya');
    await vi.waitFor(() => expect(requests.some((r) => r.path.includes('stageIds=s-hot') && r.path.includes('q=priya'))).toBe(true));
  });

  it('runs bulk actions on selected leads', async () => {
    renderLeads();
    await userEvent.click(await screen.findByLabelText('Select Priya Sharma'));
    await userEvent.selectOptions(screen.getByLabelText('Move to stage'), 's-new');
    await vi.waitFor(() => expect(requests.find((r) => r.path === '/crm/leads/bulk')?.body).toEqual({ action: 'set_stage', stageId: 's-new', leadIds: ['lead-1'] }));
  });

  it('hides write actions from read-only members', async () => {
    permissions = ['leads.read', 'leads.view_all'];
    renderLeads();
    await screen.findByText('Priya Sharma');
    expect(screen.queryByRole('button', { name: /New lead/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Import/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Select Priya Sharma')).not.toBeInTheDocument();
  });
});

describe('CSV column guessing', () => {
  it('maps common headers to AI Call Sathi columns', () => {
    const targets = ['first_name', 'last_name', 'email', 'phone', 'company', 'budget_amount', 'bhk'];
    expect(guessColumn('First Name', targets)).toBe('first_name');
    expect(guessColumn('Mobile', targets)).toBe('phone');
    expect(guessColumn('E-mail', targets)).toBe('email');
    expect(guessColumn('Budget', targets)).toBe('budget_amount');
    expect(guessColumn('BHK', targets)).toBe('bhk');
    expect(guessColumn('Favourite colour', targets)).toBe('');
  });
});
