import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PlanDTO, PlanFeatureDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { HomeRoute, LandingPage } from '../LandingPage';
import { AdminPlansPage } from './AdminPlans';

const features: PlanFeatureDTO[] = [
  { key: 'crm_basic', name: 'CRM — leads, contacts, pipeline', description: null, kind: 'boolean' },
  { key: 'website_chatbot', name: 'Website chatbot', description: null, kind: 'boolean' },
  { key: 'websites', name: 'Connected websites', description: null, kind: 'limit' },
];
const plan = (over: Partial<PlanDTO>): PlanDTO => ({
  id: 'p1', key: 'starter', name: 'Starter', description: 'For small teams', status: 'active', isPublic: true, isCustom: false, trialDays: 14, sortOrder: 10,
  prices: [
    { id: 'pr1', interval: 'month', currency: 'INR', amountMinor: 249900, taxRateBps: 1800, status: 'active' },
    { id: 'pr2', interval: 'month', currency: 'USD', amountMinor: 2900, taxRateBps: 0, status: 'active' },
  ],
  entitlements: { features: { crm_basic: true, website_chatbot: false }, limits: { websites: 1 } },
  ...over,
});
const catalog = { plans: [plan({}), plan({ id: 'p2', key: 'enterprise', name: 'Enterprise', isCustom: true, prices: [], entitlements: { features: { crm_basic: true, website_chatbot: true }, limits: { websites: null } } })], features };

let session: unknown = null;
const sent: Array<{ method: string; path: string; body: unknown }> = [];
beforeEach(() => {
  session = null;
  sent.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockImplementation(async () => ({ data: { session }, error: null }) as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      sent.push({ method: init.method, path, body: JSON.parse(String(init.body ?? '{}')) });
      return json({});
    }
    if (path === '/public/plans' || path === '/admin/billing/plans') return json(catalog);
    if (path === '/me') return json({ profile: { id: 'u1' }, memberships: [], isSuperadmin: false });
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

// Full landing page renders many animated elements; allow more time on slow machines.
describe('landing page', { timeout: 15_000 }, () => {
  it('shows live pricing for visitors and switches currency', async () => {
    renderRoutes([{ path: '/', element: <HomeRoute /> }], '/');
    expect(await screen.findByRole('heading', { name: /AI agents that call/ })).toBeInTheDocument();
    expect(await screen.findByText('₹2,499')).toBeInTheDocument();
    expect(screen.getByText(/Includes 18% tax/)).toBeInTheDocument();
    expect(screen.getByText('1 connected websites')).toBeInTheDocument();
    expect(screen.getByText('Unlimited connected websites')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact sales' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '$ USD' }));
    expect(await screen.findByText('$29')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Start free trial' })[0]).toHaveAttribute('href', '/register');
  });

  it('shows the landing page at /home while signed in, with a way back to the dashboard', async () => {
    session = { access_token: 't', user: { id: 'u1' } };
    renderRoutes([{ path: '/home', element: <LandingPage /> }], '/home');
    expect(await screen.findByRole('heading', { name: /AI agents that call/ })).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getAllByRole('link', { name: /Open dashboard/ })[0]).toHaveAttribute('href', '/'));
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('sends signed-in users to their dashboard', async () => {
    session = { access_token: 't', user: { id: 'u1' } };
    const { router } = renderRoutes([{ path: '/', element: <HomeRoute /> }, { path: '/onboarding', element: <p>Onboarding</p> }], '/');
    expect(await screen.findByText('Onboarding')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/onboarding');
  });
});

describe('AdminPlansPage', () => {
  it('adds a price in minor units with tax in basis points', async () => {
    renderRoutes([{ path: '/admin/plans', element: <AdminPlansPage /> }], '/admin/plans');
    await userEvent.type(await screen.findByLabelText('Amount'), '2999');
    await userEvent.click(screen.getByRole('button', { name: /Add price/ }));
    await vi.waitFor(() =>
      expect(sent[0]).toEqual({ method: 'POST', path: '/admin/billing/plans/p1/prices', body: { interval: 'month', currency: 'INR', amountMinor: 299900, taxRateBps: 1800, replaceActive: true } }),
    );
  });

  it('saves features and limits (empty limit = unlimited)', async () => {
    renderRoutes([{ path: '/admin/plans', element: <AdminPlansPage /> }], '/admin/plans');
    await userEvent.click(await screen.findByLabelText('Website chatbot'));
    await userEvent.clear(screen.getByLabelText('Connected websites'));
    await userEvent.click(screen.getByRole('button', { name: 'Save features and limits' }));
    await vi.waitFor(() =>
      expect(sent[0]).toEqual({ method: 'PUT', path: '/admin/billing/plans/p1/entitlements', body: { features: { crm_basic: true, website_chatbot: true }, limits: { websites: null } } }),
    );
  });

  it('archives a plan and edits details', async () => {
    renderRoutes([{ path: '/admin/plans', element: <AdminPlansPage /> }], '/admin/plans');
    await userEvent.click(await screen.findByRole('button', { name: 'Archive plan' }));
    await vi.waitFor(() => expect(sent[0]).toEqual({ method: 'PATCH', path: '/admin/billing/plans/p1', body: { status: 'archived' } }));
    const list = screen.getByRole('list', { name: 'Plans' });
    await userEvent.click(within(list).getByRole('button', { name: /Enterprise/ }));
    expect(await screen.findByText(/No prices yet \(fine for a custom plan\)/)).toBeInTheDocument();
  });
});
