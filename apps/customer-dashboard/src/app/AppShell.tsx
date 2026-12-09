import { useQuery } from '@tanstack/react-query';
import { AudioLines, Check, ChevronsUpDown, House, LogOut, Menu, Plus, ShieldCheck, UserRound, X } from 'lucide-react';
import * as React from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { daysUntil, useBillingState } from '@/hooks/use-billing';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/primitives';
import { EmptyState, ErrorState, FullPageSpinner } from '@/components/ui/states';
import { can, rememberOrganization, useCurrentMembership } from '@/hooks/use-me';
import { api } from '@/lib/api';
import { cn, formatDate, initials } from '@/lib/utils';
import { ROLE_LABELS } from '@voxlead/shared-types';
import { ThemeToggle } from '@/lib/theme';
import { NAV_ITEMS } from './navigation';

export function Logo({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-2 font-semibold tracking-tight', className)}>
      <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <AudioLines className="size-4" aria-hidden />
      </span>
      AI Call Sathi
    </div>
  );
}

function Sidebar({ orgId, onNavigate }: { orgId: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-4">
      {NAV_ITEMS.map((item) => (
        <NavLink
          key={item.slug}
          to={`/o/${orgId}/${item.slug}`}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'group flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
              isActive ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )
          }
        >
          <item.icon className="size-4 shrink-0" aria-hidden />
          <span className="flex-1 truncate">{item.label}</span>
          {item.status === 'planned' && (
            <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70" title={`Planned — Phase ${item.phase}`}>
              Soon
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function OrgSwitcher() {
  const { data, membership } = useCurrentMembership();
  const navigate = useNavigate();
  if (!data || !membership) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="h-10 w-full justify-between gap-2 px-3" aria-label="Switch organization">
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded bg-primary/10 text-xs font-semibold text-primary">
              {initials(membership.organization.name)}
            </span>
            <span className="truncate">{membership.organization.name}</span>
          </span>
          <ChevronsUpDown className="opacity-50" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
        {data.memberships.map((m) => (
          <DropdownMenuItem
            key={m.organization.id}
            onSelect={() => {
              rememberOrganization(m.organization.id);
              navigate(`/o/${m.organization.id}/overview`);
            }}
          >
            <span className="flex-1 truncate">{m.organization.name}</span>
            <span className="text-xs text-muted-foreground">{ROLE_LABELS[m.role]}</span>
            {m.organization.id === membership.organization.id && <Check aria-label="Current" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate('/onboarding?new=1')}>
          <Plus aria-hidden /> Create organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const { data, orgId } = useCurrentMembership();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const profile = data?.profile;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full" aria-label="Account menu">
          <span className="flex size-8 items-center justify-center rounded-full bg-secondary text-xs font-semibold">
            {initials(profile?.fullName ?? profile?.email)}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="space-y-0.5">
          <p className="truncate text-sm font-medium text-foreground">{profile?.fullName ?? 'Your account'}</p>
          <p className="truncate font-normal">{profile?.email}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate(`/o/${orgId}/settings?tab=profile`)}>
          <UserRound aria-hidden /> Profile & security
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate('/home')}>
          <House aria-hidden /> AI Call Sathi home page
        </DropdownMenuItem>
        {data?.isSuperadmin && (
          <DropdownMenuItem onSelect={() => navigate('/admin')}>
            <ShieldCheck aria-hidden /> Superadmin console
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={async () => {
            await signOut('local');
            navigate('/login', { replace: true });
          }}
        >
          <LogOut aria-hidden /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Shows the API's integration environment (mock / sandbox / live) as reported by /health. */
function IntegrationModeBadge() {
  const { data } = useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => api.get<{ integrationMode: 'mock' | 'sandbox' | 'live' }>('/health', signal),
    staleTime: 5 * 60_000,
  });
  if (!data) return null;
  const variant = data.integrationMode === 'live' ? 'destructive' : data.integrationMode === 'sandbox' ? 'warning' : 'secondary';
  return (
    <Badge variant={variant} title="Integration environment">
      {data.integrationMode === 'mock' ? 'Mock mode · simulated data' : `${data.integrationMode} mode`}
    </Badge>
  );
}

/** Subscription warnings shown on every page (except the Subscription page itself). */
function SubscriptionBanner({ orgId }: { orgId: string }) {
  const { membership } = useCurrentMembership();
  const { data } = useBillingState(orgId);
  const { pathname } = useLocation();
  if (!data || pathname.endsWith('/subscription') || pathname.includes('/subscription/')) return null;
  const canManage = can(membership, 'billing.manage');
  const cta = canManage ? (
    <Link to={`/o/${orgId}/subscription`} className="font-medium underline underline-offset-2">
      {data.state === 'none' ? 'Choose a plan' : 'Manage subscription'}
    </Link>
  ) : (
    <span>Ask an owner or admin to manage the subscription.</span>
  );
  const trialDays = daysUntil(data.subscription?.trialEndsAt);
  let tone: 'info' | 'warning' | 'destructive' | null = null;
  let message = '';
  if (data.state === 'none') {
    tone = 'info';
    message = 'Choose a plan or start a free trial to unlock AI Call Sathi.';
  } else if (data.state === 'trialing' && trialDays !== null && trialDays <= 5) {
    tone = 'info';
    message = `Your free trial ends in ${trialDays} ${trialDays === 1 ? 'day' : 'days'}.`;
  } else if (data.state === 'grace') {
    tone = 'warning';
    message = `Your last payment failed. Access continues until ${data.subscription?.graceEndsAt ? formatDate(data.subscription.graceEndsAt) : 'the grace period ends'}.`;
  } else if (data.state === 'paused') {
    tone = 'warning';
    message = 'Your subscription is paused. Features are unavailable; your data is kept.';
  } else if (data.state === 'expired') {
    tone = 'destructive';
    message = 'Your subscription has ended. Your data is safe. Renew to use AI Call Sathi features again.';
  }
  if (!tone) return null;
  return (
    <div
      role={tone === 'destructive' ? 'alert' : 'status'}
      className={cn(
        'flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-2 text-sm sm:px-6',
        tone === 'info' && 'bg-primary/5',
        tone === 'warning' && 'bg-warning/15',
        tone === 'destructive' && 'bg-destructive/10 text-destructive',
      )}
    >
      <span>{message}</span>
      {cta}
    </div>
  );
}

export function AppShell() {
  const { membership, orgId, isLoading, error, refetch, data } = useCurrentMembership();
  const [mobileOpen, setMobileOpen] = React.useState(false);

  React.useEffect(() => {
    if (membership) rememberOrganization(membership.organization.id);
  }, [membership]);

  if (isLoading) return <FullPageSpinner />;
  if (error) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <ErrorState error={error} onRetry={() => refetch()} />
      </div>
    );
  }
  if (!membership) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <EmptyState
          title="Organization not found"
          description="It may have been deleted, or you are no longer a member."
          action={
            <Button asChild>
              <Link to={data?.memberships.length ? '/' : '/onboarding'}>Go to my organizations</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const sidebarContent = (onNavigate?: () => void) => (
    <>
      <div className="flex h-16 items-center px-6">
        <Link to="/home" aria-label="AI Call Sathi home page" title="AI Call Sathi home page" onClick={onNavigate} className="rounded-md focus-visible:outline-2 focus-visible:outline-ring">
          <Logo />
        </Link>
      </div>
      <div className="px-3 pb-3">
        <OrgSwitcher />
      </div>
      <Sidebar orgId={orgId} onNavigate={onNavigate} />
    </>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r bg-sidebar lg:flex">{sidebarContent()}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button className="absolute inset-0 bg-black/40" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />
          <aside className="relative flex h-full w-72 flex-col bg-sidebar shadow-xl">
            <Button variant="ghost" size="icon" className="absolute right-2 top-3" onClick={() => setMobileOpen(false)} aria-label="Close navigation">
              <X />
            </Button>
            {sidebarContent(() => setMobileOpen(false))}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur sm:px-6">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
            <Menu />
          </Button>
          <div className="flex-1" />
          {membership.organization.status === 'suspended' && <Badge variant="destructive">Organization suspended</Badge>}
          <IntegrationModeBadge />
          <ThemeToggle />
          <UserMenu />
        </header>
        <SubscriptionBanner orgId={orgId} />
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-6xl">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}
