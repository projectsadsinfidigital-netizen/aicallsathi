import { useQuery } from '@tanstack/react-query';
import type { InvitationDTO, MemberDTO } from '@voxlead/shared-types';
import { ROLE_LABELS } from '@voxlead/shared-types';
import { BarChart3, Building2, ShieldCheck, UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/app/AppShell';
import { NAV_ITEMS } from '@/app/navigation';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Skeleton } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';

function StatCard({ label, value, loading, hint }: { label: string; value: ReactNode; loading?: boolean; hint?: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? <Skeleton className="h-8 w-16" /> : <p className="text-3xl font-semibold tracking-tight">{value}</p>}
        {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export function OverviewPage() {
  const { membership, orgId } = useCurrentMembership();
  const members = useQuery({
    queryKey: queryKeys.members(orgId),
    queryFn: ({ signal }) => api.get<MemberDTO[]>(`/organizations/${orgId}/members`, signal),
    enabled: can(membership, 'members.read'),
  });
  const canInvite = can(membership, 'members.invite');
  const invitations = useQuery({
    queryKey: queryKeys.invitations(orgId, 'pending'),
    queryFn: ({ signal }) => api.get<InvitationDTO[]>(`/organizations/${orgId}/invitations?status=pending`, signal),
    enabled: canInvite,
  });

  if (!membership) return null;
  const upcoming = NAV_ITEMS.filter((n) => n.status === 'planned').sort((a, b) => a.phase - b.phase).slice(0, 4);

  return (
    <>
      <PageHeader
        title={membership.organization.name}
        description={`Organization overview · your role: ${ROLE_LABELS[membership.role]}`}
        actions={
          canInvite && (
            <Button asChild>
              <Link to={`/o/${orgId}/team`}>
                <UserPlus aria-hidden /> Invite team
              </Link>
            </Button>
          )
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Team members" value={members.data?.length ?? '—'} loading={members.isLoading} />
        <StatCard
          label="Pending invitations"
          value={canInvite ? (invitations.data?.length ?? '—') : '—'}
          loading={canInvite && invitations.isLoading}
          hint={canInvite ? undefined : 'Visible to owners and admins'}
        />
        <StatCard label="Your role" value={ROLE_LABELS[membership.role]} />
        <StatCard
          label="Provider accounts"
          value={<Badge variant="secondary">Customer-owned</Badge>}
          hint="You connect and pay your own providers"
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Lead & call metrics</CardTitle>
            <CardDescription>Real, database-backed metrics appear here once the CRM (Phase 3) and voice engine (Phase 6) are live.</CardDescription>
          </CardHeader>
          <CardContent>
            <EmptyState
              icon={BarChart3}
              title="No metrics yet"
              description="AI Call Sathi never shows fabricated numbers. Leads, calls, appointments and campaign performance will be reported from your actual data."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Coming next</CardTitle>
            <CardDescription>On the AI Call Sathi roadmap</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {upcoming.map((item) => (
              <Link key={item.slug} to={`/o/${orgId}/${item.slug}`} className="flex items-center gap-3 rounded-md p-2 hover:bg-muted">
                <item.icon className="size-4 text-muted-foreground" aria-hidden />
                <span className="flex-1 text-sm">{item.label}</span>
                <Badge variant="outline">Phase {item.phase}</Badge>
              </Link>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center gap-3">
            <Building2 className="size-5 text-primary" aria-hidden />
            <div>
              <CardTitle>Organization</CardTitle>
              <CardDescription>
                {membership.organization.slug} · {membership.organization.defaultTimezone}
                {membership.organization.countryCode ? ` · ${membership.organization.countryCode}` : ''}
              </CardDescription>
            </div>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center gap-3">
            <ShieldCheck className="size-5 text-success" aria-hidden />
            <div>
              <CardTitle>Tenant isolation</CardTitle>
              <CardDescription>Your data is isolated by organization with database-level row security.</CardDescription>
            </div>
          </CardHeader>
        </Card>
      </div>
    </>
  );
}
