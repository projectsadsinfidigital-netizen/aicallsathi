import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConversationDTO, MembershipDTO, MessageDTO, PermissionKey } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { ApiKeysTab } from '../settings/ApiKeysTab';
import { MessagesPage } from './MessagesPage';

let permissions: PermissionKey[] = [];
vi.mock('@/hooks/use-me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-me')>()),
  useCurrentMembership: () => ({
    orgId: 'org-1',
    membership: { memberId: 'm1', role: 'owner', permissions, organization: { id: 'org-1', name: 'Acme', status: 'active', countryCode: 'IN', defaultTimezone: 'Asia/Kolkata' } } as unknown as MembershipDTO,
  }),
}));

const conv = (over: Partial<ConversationDTO>): ConversationDTO => ({
  id: 'c1', channel: 'whatsapp', providerAccountId: 'acc', providerName: 'WhatsApp Cloud API', environment: 'sandbox', address: '+919822222222',
  contact: { id: 'ct1', name: 'Meera Shah' }, leadId: 'l1', lastMessageAt: '', lastInboundAt: '2026-01-01T00:00:00Z', replyWindowEndsAt: '2026-01-02T00:00:00Z',
  unreadCount: 1, lastMessage: { body: 'Is the flat available?', direction: 'inbound', status: 'received' }, ...over,
});
const msg: MessageDTO = { id: 'm1', conversationId: 'c1', direction: 'inbound', channel: 'whatsapp', status: 'received', body: 'Is the flat available?', subject: null, templateName: null, error: null, sentBy: null, createdAt: '2026-01-01T00:00:00Z', sentAt: null, deliveredAt: null, readAt: null };

const sent: Array<{ path: string; body: unknown }> = [];
let blockNext = false;
beforeEach(() => {
  permissions = ['messages.read', 'messages.send', 'api_keys.manage'];
  sent.length = 0;
  blockNext = false;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1', '');
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : data), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body ?? '{}'));
      sent.push({ path, body });
      if (path === '/messages' && blockNext) {
        return json({ error: { code: 'MESSAGE_BLOCKED', message: 'This message was blocked by a compliance check. See the reasons.', details: { reasons: ['No active sms consent record'], checks: [{ name: 'consent', ok: false, detail: 'No active sms consent record' }, { name: 'address', ok: true }] } } }, 422);
      }
      if (path === '/api-keys') return json({ id: 'k1', name: body.name, prefix: 'vxk_abcdefgh', scopes: body.scopes, lastUsedAt: null, expiresAt: null, revokedAt: null, createdAt: '', key: 'vxk_abcdefgh_SECRET' }, 201);
      return json({ message: { ...msg, id: 'm2', direction: 'outbound', status: 'sent' }, conversationId: 'c1' });
    }
    if (path === '/conversations') return json([conv({}), conv({ id: 'c2', channel: 'sms', address: '+919800000101', contact: { id: 'ct2', name: 'Asha' }, replyWindowEndsAt: null, lastMessage: null })]);
    if (path === '/conversations/c1/messages') return json({ conversation: conv({}), messages: [msg] });
    if (path === '/conversations/c2/messages') return json({ conversation: conv({ id: 'c2', channel: 'sms', address: '+919800000101', contact: { id: 'ct2', name: 'Asha' }, replyWindowEndsAt: null }), messages: [] });
    if (path === '/message-templates') return json([{ id: 't1', channel: 'whatsapp', name: 'welcome_message', language: 'en', category: 'MARKETING', subject: null, body: 'Hi {{1}}', variables: ['{{first_name}}'], origin: 'synced', providerAccountId: 'acc', createdAt: '' }]);
    if (path === '/messages/options') return json({ whatsapp: [], sms: [], email: [] });
    if (path === '/api-keys') return json([]);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('MessagesPage', () => {
  it('shows conversations; a closed WhatsApp window allows templates only', async () => {
    renderRoutes([{ path: '/o/:orgId/messages', element: <MessagesPage /> }], '/o/org-1/messages');
    await userEvent.click(await screen.findByRole('button', { name: /Meera Shah/ }));
    expect(await screen.findByText(/24-hour reply window is closed/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Template'), 't1');
    await userEvent.click(screen.getByRole('button', { name: /Send/ }));
    await vi.waitFor(() => expect(sent[0]).toMatchObject({ path: '/messages', body: { channel: 'whatsapp', conversationId: 'c1', templateId: 't1' } }));
  });

  it('explains which compliance check blocked a message', async () => {
    blockNext = true;
    renderRoutes([{ path: '/o/:orgId/messages', element: <MessagesPage /> }], '/o/org-1/messages');
    await userEvent.click(await screen.findByRole('button', { name: /Asha/ }));
    await userEvent.type(await screen.findByLabelText('Message'), 'Hello');
    await userEvent.click(screen.getByRole('button', { name: /Send/ }));
    expect(await screen.findByText(/blocked by a compliance check/)).toBeInTheDocument();
    expect(screen.getByText('No active sms consent record')).toBeInTheDocument();
  });
});

describe('ApiKeysTab', () => {
  it('shows a new key once', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ApiKeysTab orgId="org-1" /></QueryClientProvider>);
    await userEvent.type(screen.getByLabelText('Name'), 'Website backend');
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('vxk_abcdefgh_SECRET')).toBeInTheDocument();
    expect(screen.getByText(/will not be shown again/)).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ path: '/api-keys', body: { name: 'Website backend', scopes: ['leads:write'] } });
  });
});
