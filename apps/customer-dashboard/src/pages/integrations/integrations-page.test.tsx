import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IntegrationCatalogDTO, MembershipDTO, PermissionKey, ProviderAccountDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { IntegrationsPage } from './IntegrationsPage';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active' } } as unknown as MembershipDTO,
  }),
}));

const catalog: IntegrationCatalogDTO = {
  maxEnvironment: 'sandbox',
  credentialsEncryptionReady: true,
  publicApiUrl: null,
  providers: [
    {
      key: 'twilio', name: 'Twilio', category: 'telephony', description: 'International voice', availability: 'available', environments: ['sandbox', 'live'],
      fields: [
        { key: 'accountSid', label: 'Account SID', secret: false, required: true },
        { key: 'authToken', label: 'Auth token', secret: true, required: true },
      ],
      capabilities: ['outbound_calls'], credentialsHelp: 'Twilio Console', docsUrl: null, supportsNumberSync: true, notes: [],
    },
    { key: 'whatsapp_cloud', name: 'WhatsApp Cloud API', category: 'messaging', description: 'WhatsApp', availability: 'planned', plannedPhase: 8, environments: [], fields: [], capabilities: [], credentialsHelp: '', docsUrl: null, supportsNumberSync: false, notes: [] },
  ],
};

const account: ProviderAccountDTO = {
  id: 'acc-1', provider: 'twilio', providerName: 'Twilio', category: 'telephony', displayName: 'Twilio (sandbox)', environment: 'sandbox', accountOwnershipMode: 'customer_owned',
  status: 'connected', config: { accountSid: 'AC123' }, credentialHints: { authToken: '••••cdef' }, credentialsUpdatedAt: null, providerDetails: { accountType: 'Trial' },
  capabilities: ['outbound_calls'], lastTestedAt: null, lastTestOk: true, lastError: null, phoneNumberCount: 1, createdAt: '', disconnectedAt: null,
};

const posts: Array<{ path: string; body: any }> = [];
beforeEach(() => {
  permissions = ['integrations.read', 'integrations.manage'];
  posts.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1/integrations', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return json({ ok: true, message: 'Connected to Twilio (Trial).', account: { ...account, phoneNumbers: [], events: [] } });
    }
    if (path === '/catalog') return json(catalog);
    if (path === '') return json([account]);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

const render = () => renderRoutes([{ path: '/o/:orgId/integrations', element: <IntegrationsPage /> }], '/o/org-1/integrations');

describe('IntegrationsPage', () => {
  it('shows connected accounts with masked credentials and planned providers', async () => {
    render();
    expect(await screen.findByText('Twilio (sandbox)')).toBeInTheDocument();
    expect(screen.getByText(/authToken ••••cdef/)).toBeInTheDocument();
    expect(screen.getByText('Phase 8')).toBeInTheDocument();
  });

  it('connects with secrets in a password field, split from config', async () => {
    render();
    const card = (await screen.findByText('International voice')).closest('div.rounded-xl') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Connect' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Auth token')).toHaveAttribute('type', 'password');
    await userEvent.type(within(dialog).getByLabelText('Account SID'), 'AC123');
    await userEvent.type(within(dialog).getByLabelText('Auth token'), 'secret');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect & test' }));
    await vi.waitFor(() =>
      expect(posts[0]).toEqual({ path: '', body: { provider: 'twilio', environment: 'sandbox', credentials: { authToken: 'secret' }, config: { accountSid: 'AC123' }, confirmLive: false } }),
    );
  });

  it('is read-only without integrations.manage', async () => {
    permissions = ['integrations.read'];
    render();
    await screen.findByText('Twilio (sandbox)');
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
  });
});
