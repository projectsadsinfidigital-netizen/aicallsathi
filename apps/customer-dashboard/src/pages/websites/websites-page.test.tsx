import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MembershipDTO, PermissionKey, WebsiteDetailDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { WebsitesPage, withKeys } from './WebsitesPage';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active', countryCode: 'IN', defaultTimezone: 'Asia/Kolkata' } } as unknown as MembershipDTO,
  }),
}));

const consent = { enabled: false, channels: [], text: '' };
const site: WebsiteDetailDTO = {
  id: 'w1', name: 'Main site', domain: 'acme.test', allowSubdomains: false, siteKey: 'vxs_abcdefghijklmnopqrst', status: 'active', verified: false, verifiedAt: null, verificationMethod: null,
  lastCheckAt: null, lastCheckError: null, analyticsEnabled: true, chatbot: { enabled: false, agentId: null, title: 'Chat with us', color: '#2563eb', consent }, createdAt: '', updatedAt: '',
  forms: [], embedSnippet: '<script src="http://api.test/api/v1/widget/v1.js" data-site="vxs_abcdefghijklmnopqrst" async></script>',
  verification: { dnsRecordName: '_voxlead.acme.test', dnsRecordValue: 'voxlead-site-verification=tok', fileUrl: 'https://acme.test/.well-known/voxlead-verification.txt', fileContent: 'tok', simulationAllowed: true },
};

const sent: Array<{ path: string; method: string; body: unknown }> = [];
beforeEach(() => {
  permissions = ['websites.read', 'websites.manage', 'agents.read'];
  sent.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1', '');
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body ?? '{}'));
      sent.push({ path, method: init.method, body });
      if (path === '/websites/w1/verify') return json({ verified: true, method: 'simulated', error: null, website: { ...site, verified: true } });
      return json({ id: 'f1' }, 201);
    }
    if (path === '/websites') return json([site]);
    if (path === '/websites/w1') return json(site);
    if (path.startsWith('/agents')) return json([{ id: 'a1', name: 'Web bot', currentVersion: 2, status: 'published' }, { id: 'a2', name: 'Draft bot', currentVersion: null, status: 'draft' }]);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

const render = () => renderRoutes([{ path: '/o/:orgId/website', element: <WebsitesPage /> }], '/o/org-1/website');

describe('WebsitesPage', () => {
  it('shows verification steps and the embed snippet, and simulates verification for test domains', async () => {
    render();
    expect(await screen.findByText('_voxlead.acme.test')).toBeInTheDocument();
    expect(screen.getByText(site.embedSnippet)).toBeInTheDocument();
    expect(screen.getByText('not verified')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Simulate verification' }));
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ path: '/websites/w1/verify', body: { method: 'simulated' } }));
  });

  it('builds a form with keys derived from labels', async () => {
    render();
    await userEvent.click(await screen.findByRole('tab', { name: 'Forms' }));
    await userEvent.click(screen.getByRole('button', { name: /New form/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create form' }));
    await vi.waitFor(() => expect(sent[0]?.path).toBe('/websites/w1/forms'));
    const body = sent[0]!.body as { fields: Array<{ key: string; maps: string }> };
    expect(body.fields.map((f) => [f.key, f.maps])).toEqual([['name', 'fullName'], ['email', 'email'], ['phone', 'phone'], ['message', 'requirements']]);
  });

  it('offers only published agents for the chatbot', async () => {
    render();
    await userEvent.click(await screen.findByRole('tab', { name: 'Chatbot' }));
    expect(await screen.findByRole('option', { name: 'Web bot (v2)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Draft bot/ })).not.toBeInTheDocument();
  });

  it('hides management without websites.manage', async () => {
    permissions = ['websites.read'];
    render();
    expect(await screen.findByText('_voxlead.acme.test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Connect website/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check DNS record' })).not.toBeInTheDocument();
  });
});

describe('withKeys', () => {
  it('makes unique keys', () => {
    const f = { type: 'text' as const, required: false, options: [], maps: 'none' as const };
    expect(withKeys([{ ...f, key: '', label: 'Your name' }, { ...f, key: '', label: 'Your name' }, { ...f, key: '', label: '2nd' }]).map((x) => x.key)).toEqual(['your_name', 'your_name_2', 'f_2nd']);
  });
});
