import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BillingStateDTO, InvoiceDTO, MembershipDTO, PermissionKey, PlanCatalogDTO, PlanDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { InvoicesPage } from './InvoicesPage';
import { SubscriptionPage } from './SubscriptionPage';

let permissions: PermissionKey[] = [];

vi.mock('@/hooks/use-me', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-me')>();
  return {
    ...actual,
    useCurrentMembership: () => ({
      orgId: 'org-1',
      membership: {
        memberId: 'm1',
        role: 'owner',
        permissions,
        organization: { id: 'org-1', name: 'Acme', status: 'active', countryCode: 'IN' },
      } as unknown as MembershipDTO,
    }),
  };
});

const plan = (key: string, name: string, monthly: number, extra: Partial<PlanDTO> = {}): PlanDTO => ({
  id: `p-${key}`,
  key,
  name,
  description: `${name} plan`,
  status: 'active',
  isPublic: true,
  isCustom: false,
  trialDays: 14,
  sortOrder: 0,
  prices: monthly
    ? [
        { id: `${key}-m`, interval: 'month', currency: 'INR', amountMinor: monthly, taxRateBps: 1800, status: 'active' },
        { id: `${key}-y`, interval: 'year', currency: 'INR', amountMinor: monthly * 10, taxRateBps: 1800, status: 'active' },
      ]
    : [],
  entitlements: { features: { crm_basic: true }, limits: { team_members: 3, ai_agents: 1, websites: 1 } },
  ...extra,
});

const catalog: PlanCatalogDTO = {
  plans: [plan('starter', 'Starter', 249_900), plan('growth', 'Growth', 699_900), plan('enterprise', 'Enterprise', 0, { isCustom: true, trialDays: 0 })],
  features: [{ key: 'crm_basic', name: 'CRM — leads, contacts, pipeline', description: null, kind: 'boolean' }],
  billingMode: 'mock',
  region: { currency: 'INR', provider: 'mock' },
};

const noPlan: BillingStateDTO = {
  state: 'none',
  hasAccess: false,
  subscriptionId: null,
  plan: null,
  subscription: null,
  features: {},
  limits: {},
  usage: { team_members: 1 },
  trialEligible: true,
  billingMode: 'mock',
  pauseEnabled: false,
};

const invoice: InvoiceDTO = {
  id: 'inv-1',
  number: 'TEST-2026-000001',
  status: 'paid',
  currency: 'INR',
  subtotalMinor: 211_780,
  taxMinor: 38_120,
  totalMinor: 249_900,
  amountPaidMinor: 249_900,
  taxRateBps: 1800,
  description: 'AI Call Sathi Starter plan — monthly subscription',
  lineItems: [],
  billingSnapshot: {},
  periodStart: null,
  periodEnd: null,
  issuedAt: '2026-11-27T00:00:00Z',
  paidAt: '2026-11-27T00:00:00Z',
  provider: 'mock',
  environment: 'mock',
};

let state: BillingStateDTO;
const posts: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  permissions = ['org.read', 'billing.read', 'billing.manage'];
  state = noPlan;
  posts.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 'token', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1/organizations/org-1/billing', '');
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      if (path === '/trial') {
        state = { ...noPlan, state: 'trialing', hasAccess: true, trialEligible: false, plan: { key: 'growth', name: 'Growth' } };
        return json({ status: 'trialing', plan: { key: 'growth', name: 'Growth' } }, 201);
      }
      if (path === '/checkout') return json({ kind: 'mock', subscriptionId: 'sub-1', checkoutId: 'cs' }, 201);
    }
    if (path === '/state') return json(state);
    if (path === '/plans') return json(catalog);
    if (path === '/subscription') return json({ subscription: null, events: [] });
    if (path === '/invoices') return json([invoice]);
    if (path === '/payments') return json([]);
    return json(null, 404);
  });
});
afterEach(() => vi.restoreAllMocks());

function renderSubscription() {
  return renderRoutes(
    [
      { path: '/o/:orgId/subscription', element: <SubscriptionPage /> },
      { path: '/o/:orgId/subscription/mock-checkout/:subscriptionId', element: <p>Mock checkout page</p> },
    ],
    '/o/org-1/subscription',
  );
}

describe('SubscriptionPage', () => {
  it('shows INR plans with GST, the mock-mode warning and the usage-billing separation note', async () => {
    renderSubscription();
    expect(await screen.findByText('Mock billing mode — payments are simulated')).toBeInTheDocument();
    expect(await screen.findByText('₹2,499')).toBeInTheDocument();
    expect(screen.getByText('₹6,999')).toBeInTheDocument();
    expect(screen.getAllByText('Incl. 18% GST').length).toBeGreaterThan(0);
    expect(screen.getByText('Your subscription covers AI Call Sathi software only')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact sales' })).toBeInTheDocument();
  });

  it('shows annual prices with the computed saving', async () => {
    renderSubscription();
    await userEvent.click(await screen.findByRole('radio', { name: 'Annual' }));
    expect(await screen.findByText('₹24,990')).toBeInTheDocument();
    expect(screen.getAllByText(/save 17% vs monthly/).length).toBe(2);
  });

  it('starts a free trial', async () => {
    renderSubscription();
    const growth = (await screen.findByText('Growth plan')).closest('div.rounded-xl') as HTMLElement;
    await userEvent.click(within(growth).getByRole('button', { name: 'Start 14-day free trial' }));
    expect(posts).toContainEqual({ path: '/trial', body: { planKey: 'growth' } });
  });

  it('confirms before checkout and then opens the simulated checkout', async () => {
    const { router } = renderSubscription();
    await userEvent.click(await screen.findByRole('button', { name: 'Subscribe to Starter' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Mock mode: you will choose a simulated payment result/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Continue to payment' }));
    await screen.findByText('Mock checkout page');
    expect(posts).toContainEqual({ path: '/checkout', body: { planKey: 'starter', interval: 'month' } });
    expect(router.state.location.pathname).toBe('/o/org-1/subscription/mock-checkout/sub-1');
  });

  it('is read-only for members without billing.manage', async () => {
    permissions = ['org.read'];
    renderSubscription();
    expect(await screen.findByText('Only owners and admins can change the plan.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Subscribe to Starter' })).toBeDisabled();
  });

  it('explains an expired subscription and that data is kept', async () => {
    state = { ...noPlan, state: 'expired', plan: { key: 'starter', name: 'Starter' }, subscription: { status: 'expired', trialEndsAt: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, graceEndsAt: null }, trialEligible: false };
    renderSubscription();
    expect(await screen.findByText('Your subscription has ended')).toBeInTheDocument();
    expect(screen.getByText(/Your data is kept/)).toBeInTheDocument();
  });
});

describe('InvoicesPage', () => {
  it('lists invoices with totals', async () => {
    renderRoutes([{ path: '/o/:orgId/invoices', element: <InvoicesPage /> }], '/o/org-1/invoices');
    expect(await screen.findByText('TEST-2026-000001')).toBeInTheDocument();
    expect(screen.getByText('₹2,499')).toBeInTheDocument();
    expect(screen.getByText('No payments yet')).toBeInTheDocument();
  });

  it('is restricted without billing.read', async () => {
    permissions = ['org.read'];
    renderRoutes([{ path: '/o/:orgId/invoices', element: <InvoicesPage /> }], '/o/org-1/invoices');
    expect(await screen.findByText('Billing is restricted')).toBeInTheDocument();
  });
});
