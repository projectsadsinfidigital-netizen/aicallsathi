import type { ComponentType } from 'react';
import { createBrowserRouter, Link, Navigate, useRouteError, type RouteObject } from 'react-router';
import { GuestOnly, RequireAuth } from '@/auth/guards';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';
import { AcceptInvitationPage } from '@/pages/AcceptInvitationPage';
import { AuthCallbackPage } from '@/pages/auth/AuthCallbackPage';
import { CheckEmailPage } from '@/pages/auth/CheckEmailPage';
import { ForgotPasswordPage } from '@/pages/auth/ForgotPasswordPage';
import { LoginPage } from '@/pages/auth/LoginPage';
import { RegisterPage } from '@/pages/auth/RegisterPage';
import { ResetPasswordPage } from '@/pages/auth/ResetPasswordPage';
import { AgentEditorPage } from '@/pages/agents/AgentEditorPage';
import { AgentsPage } from '@/pages/agents/AgentsPage';
import { InvoiceDetailPage } from '@/pages/billing/InvoiceDetailPage';
import { AppointmentsPage } from '@/pages/appointments/AppointmentsPage';
import { CallDetailPage, CallsPage, ConversationsPage } from '@/pages/calls/calls';
import { CampaignDetailPage, CampaignsPage } from '@/pages/campaigns/CampaignsPage';
import { WorkflowEditorPage, WorkflowsPage } from '@/pages/workflows/WorkflowsPage';
import { IntegrationsPage } from '@/pages/integrations/IntegrationsPage';
import { MessagesPage } from '@/pages/messages/MessagesPage';
import { WebsitesPage } from '@/pages/websites/WebsitesPage';
import { ReportsPage } from '@/pages/reports/ReportsPage';
import { SupportPage } from '@/pages/support/SupportPage';
import {
  AdminDemoCallsPage,
  AdminOrganizationDetailPage,
  AdminOrganizationsPage,
  AdminOverviewPage,
  AdminShell,
  AdminSubscriptionsPage,
  AdminSupportPage,
  AdminUsersPage,
} from '@/pages/admin/AdminConsole';
import { AdminPlansPage } from '@/pages/admin/AdminPlans';
import { AdminSettingsPage } from '@/pages/admin/AdminSettings';
import { AdminSystemPage } from '@/pages/admin/AdminSystem';
import { HomeRoute, LandingPage } from '@/pages/LandingPage';
import { ContactDetailPage, ContactsPage } from '@/pages/crm/ContactsPage';
import { CrmSettingsPage } from '@/pages/crm/CrmSettingsPage';
import { LeadDetailPage } from '@/pages/crm/LeadDetailPage';
import { LeadsPage } from '@/pages/crm/LeadsPage';
import { PipelinePage } from '@/pages/crm/PipelinePage';
import { InvoicesPage } from '@/pages/billing/InvoicesPage';
import { MockCheckoutPage } from '@/pages/billing/MockCheckoutPage';
import { SubscriptionPage } from '@/pages/billing/SubscriptionPage';
import { OnboardingPage } from '@/pages/OnboardingPage';
import { OverviewPage } from '@/pages/OverviewPage';
import { PlannedFeaturePage } from '@/pages/PlannedFeaturePage';
import { SettingsPage } from '@/pages/SettingsPage';
import { TeamPage } from '@/pages/TeamPage';
import { AppShell } from './AppShell';
import { NAV_ITEMS } from './navigation';

const AVAILABLE_PAGES: Record<string, ComponentType> = {
  overview: OverviewPage,
  leads: LeadsPage,
  contacts: ContactsPage,
  pipeline: PipelinePage,
  agents: AgentsPage,
  campaigns: CampaignsPage,
  calls: CallsPage,
  conversations: ConversationsPage,
  messages: MessagesPage,
  website: WebsitesPage,
  reports: ReportsPage,
  support: SupportPage,
  workflows: WorkflowsPage,
  appointments: AppointmentsPage,
  integrations: IntegrationsPage,
  team: TeamPage,
  subscription: SubscriptionPage,
  invoices: InvoicesPage,
  settings: SettingsPage,
};

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-lg p-8">
      <EmptyState
        title="Page not found"
        description="The page you are looking for does not exist."
        action={
          <Button asChild>
            <Link to="/">Go home</Link>
          </Button>
        }
      />
    </div>
  );
}

/** Shown when a page crashes, instead of React Router's developer screen. */
export function RouteErrorPage() {
  const error = useRouteError();
  if (import.meta.env.DEV) console.error(error);
  return (
    <div className="mx-auto max-w-lg p-8">
      <EmptyState
        title="Something went wrong"
        description="This page hit an unexpected error. Reload to try again. If it keeps happening, contact support."
        action={
          <div className="flex gap-2">
            <Button onClick={() => window.location.reload()}>Reload</Button>
            <Button variant="outline" asChild>
              <Link to="/">Go home</Link>
            </Button>
          </div>
        }
      />
    </div>
  );
}

/** Every navigation item maps to a working page or a clearly marked planned page. */
const orgChildren: RouteObject[] = [
  { index: true, element: <Navigate to="overview" replace /> },
  ...NAV_ITEMS.map((item): RouteObject => {
    const Page = AVAILABLE_PAGES[item.slug];
    if (item.status === 'available' && !Page) throw new Error(`Nav item "${item.slug}" is marked available but has no page.`);
    return { path: item.slug, element: Page ? <Page /> : <PlannedFeaturePage item={item} /> };
  }),
  { path: 'subscription/mock-checkout/:subscriptionId', element: <MockCheckoutPage /> },
  { path: 'invoices/:invoiceId', element: <InvoiceDetailPage /> },
  { path: 'leads/settings', element: <CrmSettingsPage /> },
  { path: 'leads/:leadId', element: <LeadDetailPage /> },
  { path: 'contacts/:contactId', element: <ContactDetailPage /> },
  { path: 'agents/:agentId', element: <AgentEditorPage /> },
  { path: 'calls/:callId', element: <CallDetailPage /> },
  { path: 'campaigns/:campaignId', element: <CampaignDetailPage /> },
  { path: 'workflows/:workflowId', element: <WorkflowEditorPage /> },
  { path: '*', element: <NotFoundPage /> },
];

export const routes: RouteObject[] = [
  {
    // Any page crash below renders a recoverable error screen.
    errorElement: <RouteErrorPage />,
    children: [
      {
        element: <GuestOnly />,
        children: [
          { path: '/login', element: <LoginPage /> },
          { path: '/register', element: <RegisterPage /> },
          { path: '/forgot-password', element: <ForgotPasswordPage /> },
        ],
      },
      // Public landing page for visitors; signed-in users go to their dashboard.
      { path: '/', element: <HomeRoute /> },
      // The landing page itself, reachable while signed in (no logout needed).
      { path: '/home', element: <LandingPage /> },
      { path: '/check-email', element: <CheckEmailPage /> },
      { path: '/auth/callback', element: <AuthCallbackPage /> },
      { path: '/reset-password', element: <ResetPasswordPage /> },
      {
        element: <RequireAuth />,
        children: [
          { path: '/onboarding', element: <OnboardingPage /> },
          { path: '/invitations/accept', element: <AcceptInvitationPage /> },
          { path: '/o/:orgId', element: <AppShell />, errorElement: <RouteErrorPage />, children: orgChildren },
          {
            path: '/admin',
            element: <AdminShell />,
            errorElement: <RouteErrorPage />,
            children: [
              { index: true, element: <AdminOverviewPage /> },
              { path: 'organizations', element: <AdminOrganizationsPage /> },
              { path: 'organizations/:organizationId', element: <AdminOrganizationDetailPage /> },
              { path: 'users', element: <AdminUsersPage /> },
              { path: 'support', element: <AdminSupportPage /> },
              { path: 'subscriptions', element: <AdminSubscriptionsPage /> },
              { path: 'plans', element: <AdminPlansPage /> },
              { path: 'demo-calls', element: <AdminDemoCallsPage /> },
              { path: 'settings', element: <AdminSettingsPage /> },
              { path: 'system', element: <AdminSystemPage /> },
              { path: '*', element: <NotFoundPage /> },
            ],
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
