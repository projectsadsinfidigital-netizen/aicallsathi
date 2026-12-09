import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEMO_LANGUAGE_INFO,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  type AdminDemoCallDTO,
  type AdminOrganizationDetailDTO,
  type AdminOrganizationDTO,
  type AdminUserDTO,
  type PlatformStatsDTO,
  type SupportStatus,
  type SupportTicketDetailDTO,
  type SupportTicketDTO,
} from '@voxlead/shared-types';
import { Activity, ArrowLeft, Building2, CreditCard, LayoutDashboard, LifeBuoy, PhoneCall, Settings, ShieldAlert, Tags, Users } from 'lucide-react';
import * as React from 'react';
import { Link, NavLink, Outlet, useParams } from 'react-router';
import { toast } from 'sonner';
import { Logo, PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState, FullPageSpinner } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useMe } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { ThemeToggle } from '@/lib/theme';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { STATUS_LABELS, statusVariant, TicketThread } from '../support/SupportPage';

const key = (...rest: string[]) => ['admin', ...rest];
const NAV = [
  { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/admin/organizations', label: 'Organizations', icon: Building2 },
  { to: '/admin/users', label: 'Users', icon: Users },
  { to: '/admin/support', label: 'Support inbox', icon: LifeBuoy },
  { to: '/admin/demo-calls', label: 'Demo calls', icon: PhoneCall },
  { to: '/admin/plans', label: 'Plans & pricing', icon: Tags },
  { to: '/admin/subscriptions', label: 'Subscriptions', icon: CreditCard },
  { to: '/admin/settings', label: 'Platform settings', icon: Settings },
  { to: '/admin/system', label: 'System', icon: Activity },
];

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Layout for /admin: only VoxLead platform staff (Superadmins). */
export function AdminShell() {
  const me = useMe();
  if (me.isLoading) return <FullPageSpinner />;
  if (me.error) return <div className="mx-auto max-w-lg p-8"><ErrorState error={me.error} onRetry={() => me.refetch()} /></div>;
  if (!me.data?.isSuperadmin) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <EmptyState icon={ShieldAlert} title="Superadmins only" description="This console is for AI Call Sathi platform staff." action={<Button asChild><Link to="/">Go home</Link></Button>} />
      </div>
    );
  }
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-16 items-center gap-2 px-6">
          <Link to="/home" aria-label="AI Call Sathi home page" title="AI Call Sathi home page"><Logo /></Link>
          <Badge variant="destructive">Staff</Badge>
        </div>
        <nav className="space-y-1 px-3" aria-label="Superadmin">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cn('flex items-center gap-3 rounded-md px-3 py-2 text-sm', isActive ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted')}>
              <n.icon className="size-4" aria-hidden /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto flex items-center justify-between p-3">
          <ThemeToggle />
          <Button variant="ghost" size="sm" asChild>
            <Link to="/"><ArrowLeft aria-hidden /> Back to dashboard</Link>
          </Button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
        <nav className="mb-4 flex flex-wrap gap-2 md:hidden" aria-label="Superadmin sections">
          {NAV.map((n) => <Button key={n.to} size="sm" variant="outline" asChild><Link to={n.to}>{n.label}</Link></Button>)}
        </nav>
        <div className="mx-auto w-full max-w-6xl">
          <Outlet />
        </div>
      </main>
    </div>
  );
}

function Stat({ title, value, hint }: { title: string; value: React.ReactNode; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{title}</p>
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ overview
export function AdminOverviewPage() {
  const q = useQuery({ queryKey: key('stats'), queryFn: ({ signal }) => api.get<PlatformStatsDTO>('/admin/stats', signal) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const s = q.data;
  return (
    <div className="space-y-4">
      <PageHeader title="Platform overview" description="All organizations. Usage is the last 30 days." />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat title="Organizations" value={s.organizations.total} hint={`${s.organizations.suspended} suspended · ${s.organizations.createdLast30Days} new`} />
        <Stat title="Users" value={s.users.total} hint={`${s.users.createdLast30Days} new`} />
        <Stat title="Open tickets" value={s.support.open} hint={`${s.support.openPriority} priority support`} />
        <Stat title="Leads created" value={s.usageLast30Days.leads} hint={`${s.usageLast30Days.websiteLeads} from websites`} />
        <Stat title="Calls" value={s.usageLast30Days.calls} hint={`${s.usageLast30Days.callMinutes} minutes (customer provider accounts)`} />
        <Stat title="Messages" value={s.usageLast30Days.messages} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Subscriptions by status</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {s.subscriptions.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : s.subscriptions.map((x) => <Badge key={x.state} variant="outline">{x.state}: {x.count}</Badge>)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Active plans (trialing, active, past due)</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {s.plans.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : s.plans.map((x) => <Badge key={x.plan} variant="outline">{x.plan}: {x.active}</Badge>)}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ organizations
const orgVariant = (s: string) => (s === 'active' ? 'success' : s === 'suspended' ? 'destructive' : 'secondary');

export function AdminOrganizationsPage() {
  const [q, setQ] = React.useState('');
  const [status, setStatus] = React.useState('');
  const dq = useDebounced(q);
  const params = new URLSearchParams({ ...(dq ? { q: dq } : {}), ...(status ? { status } : {}) }).toString();
  const list = useQuery({ queryKey: key('orgs', params), queryFn: ({ signal }) => api.get<AdminOrganizationDTO[]>(`/admin/organizations${params ? `?${params}` : ''}`, signal) });
  return (
    <div className="space-y-4">
      <PageHeader title="Organizations" />
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Search organizations" placeholder="Search by name or slug…" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
        <NativeSelect aria-label="Status" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="deleted">Deleted</option>
        </NativeSelect>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Organization</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Members</TableHead>
                <TableHead className="text-right">Leads</TableHead>
                <TableHead className="hidden md:table-cell">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.length === 0 && (
                <TableRow><TableCell colSpan={6} className="text-muted-foreground">No organizations match.</TableCell></TableRow>
              )}
              {list.data.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>
                    <Link className="font-medium text-primary hover:underline" to={`/admin/organizations/${o.id}`}>{o.name}</Link>
                    <span className="block text-xs text-muted-foreground">{o.slug}</span>
                  </TableCell>
                  <TableCell><Badge variant={orgVariant(o.status)}>{o.status}</Badge></TableCell>
                  <TableCell>{o.plan ? `${o.plan} (${o.subscriptionStatus})` : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{o.members}</TableCell>
                  <TableCell className="text-right tabular-nums">{o.leads}</TableCell>
                  <TableCell className="hidden md:table-cell">{formatDate(o.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

export function AdminOrganizationDetailPage() {
  const { organizationId } = useParams();
  const qc = useQueryClient();
  const [suspending, setSuspending] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const q = useQuery({ queryKey: key('orgs', organizationId!), queryFn: ({ signal }) => api.get<AdminOrganizationDetailDTO>(`/admin/organizations/${organizationId}`, signal) });
  const done = (msg: string) => (toast.success(msg), setSuspending(false), setReason(''), qc.invalidateQueries({ queryKey: key() }));
  const suspend = useMutation({ mutationFn: () => api.post(`/admin/organizations/${organizationId}/suspend`, { reason }), onSuccess: () => done('Organization suspended.') });
  const reactivate = useMutation({ mutationFn: () => api.post(`/admin/organizations/${organizationId}/reactivate`), onSuccess: () => done('Organization reactivated.'), onError: (e) => toast.error(errorMessage(e)) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const o = q.data;
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild><Link to="/admin/organizations"><ArrowLeft aria-hidden /> Organizations</Link></Button>
      <PageHeader
        title={o.name}
        description={`${o.slug} · created ${formatDate(o.createdAt)} · ${o.plan ? `${o.plan} (${o.subscriptionStatus})` : 'no subscription'}`}
        actions={
          o.status === 'active' ? (
            <Button variant="destructive" onClick={() => setSuspending(true)}>Suspend</Button>
          ) : o.status === 'suspended' ? (
            <Button loading={reactivate.isPending} onClick={() => reactivate.mutate()}>Reactivate</Button>
          ) : null
        }
      />
      {o.status === 'suspended' && <Alert variant="destructive" title={`Suspended ${o.suspendedAt ? formatDateTime(o.suspendedAt) : ''}`}>{o.suspendedReason}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat title="Leads (30 days)" value={o.usageLast30Days.leads} />
        <Stat title="Calls (30 days)" value={o.usageLast30Days.calls} hint={`${o.usageLast30Days.callMinutes} minutes`} />
        <Stat title="Messages (30 days)" value={o.usageLast30Days.messages} />
        <Stat title="Members" value={o.members} hint={o.owner ? `Owner: ${o.owner.email}` : undefined} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Members</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {o.memberList.map((m) => (
                <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{m.name ? `${m.name} · ` : ''}{m.email}</span>
                  <span className="flex gap-1"><Badge variant="outline">{m.role.replace('_', ' ')}</Badge>{m.status !== 'active' && <Badge variant="secondary">{m.status}</Badge>}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Integrations (customer-owned)</CardTitle></CardHeader>
          <CardContent>
            {o.integrations.length === 0 ? <p className="text-sm text-muted-foreground">None connected.</p> : (
              <ul className="space-y-1 text-sm">
                {o.integrations.map((i, n) => <li key={n}>{i.provider} · {i.environment} · <Badge variant="outline">{i.status}</Badge></li>)}
              </ul>
            )}
            <p className="mt-2 text-xs text-muted-foreground">Credentials are encrypted and never shown here.</p>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Recent audit log</CardTitle></CardHeader>
        <CardContent>
          <ul className="space-y-1 text-sm">
            {o.recentAudit.map((a, i) => (
              <li key={i} className="flex flex-wrap gap-2">
                <span className="text-muted-foreground">{formatDateTime(a.createdAt)}</span>
                <code className="text-xs">{a.action}</code>
                <span className="text-muted-foreground">{a.actorEmail ?? 'system'}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      {suspending && (
        <Dialog open onOpenChange={(open) => !open && setSuspending(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Suspend {o.name}?</DialogTitle>
              <DialogDescription>Members can still sign in, view data and contact support, but features such as calls, messaging and CRM changes stop. The reason is shown to the organization.</DialogDescription>
            </DialogHeader>
            {suspend.error && <Alert variant="destructive" title={errorMessage(suspend.error)} />}
            <Input aria-label="Reason" placeholder="Reason (shown to the customer)" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            <DialogFooter>
              <Button variant="outline" onClick={() => setSuspending(false)}>Cancel</Button>
              <Button variant="destructive" disabled={reason.trim().length < 3} loading={suspend.isPending} onClick={() => suspend.mutate()}>Suspend</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ users
export function AdminUsersPage() {
  const [q, setQ] = React.useState('');
  const dq = useDebounced(q);
  const list = useQuery({ queryKey: key('users', dq), queryFn: ({ signal }) => api.get<AdminUserDTO[]>(`/admin/users${dq ? `?q=${encodeURIComponent(dq)}` : ''}`, signal) });
  return (
    <div className="space-y-4">
      <PageHeader title="Users" />
      <Input aria-label="Search users" placeholder="Search by email or name…" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Organizations</TableHead>
                <TableHead className="hidden md:table-cell">Joined</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <span className="font-medium">{u.email}</span> {u.isSuperadmin && <Badge variant="destructive">staff</Badge>}
                    {u.name && <span className="block text-xs text-muted-foreground">{u.name}</span>}
                  </TableCell>
                  <TableCell className="text-sm">
                    {u.organizations.length === 0 ? '—' : u.organizations.map((o) => (
                      <Link key={o.id} to={`/admin/organizations/${o.id}`} className="mr-2 text-primary hover:underline">{o.name} ({o.role.replace('_', ' ')})</Link>
                    ))}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{formatDate(u.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ support inbox
function StaffTicket({ id }: { id: string }) {
  const qc = useQueryClient();
  const [body, setBody] = React.useState('');
  const [internal, setInternal] = React.useState(false);
  const q = useQuery({ queryKey: key('support', id), queryFn: ({ signal }) => api.get<SupportTicketDetailDTO>(`/admin/support/tickets/${id}`, signal) });
  const invalidate = () => qc.invalidateQueries({ queryKey: key('support') });
  const send = useMutation({ mutationFn: () => api.post(`/admin/support/tickets/${id}/messages`, { body, internal }), onSuccess: () => (setBody(''), invalidate()), onError: (e) => toast.error(errorMessage(e)) });
  const update = useMutation({ mutationFn: (b: object) => api.patch(`/admin/support/tickets/${id}`, b), onSuccess: invalidate, onError: (e) => toast.error(errorMessage(e)) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const t = q.data;
  return (
    <div className="space-y-3 p-4">
      <div>
        <h2 className="font-semibold">#{t.number} · {t.subject}</h2>
        <p className="text-xs text-muted-foreground">
          <Link className="text-primary hover:underline" to={`/admin/organizations/${t.organization.id}`}>{t.organization.name}</Link> · {t.category.replace('_', ' ')} · opened by {t.createdBy?.name ?? 'unknown'} · assigned to {t.assignedTo?.name ?? 'nobody'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <NativeSelect aria-label="Ticket status" className="w-44" value={t.status} onChange={(e) => update.mutate({ status: e.target.value })}>
          {SUPPORT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Ticket priority" className="w-36" value={t.priority} onChange={(e) => update.mutate({ priority: e.target.value })}>
          {SUPPORT_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
        </NativeSelect>
        {t.prioritySupport && <Badge variant="warning">priority support plan</Badge>}
      </div>
      <TicketThread ticket={t} staffView />
      <div className="space-y-2">
        <textarea aria-label="Staff reply" className={cn('min-h-24 w-full rounded-md border bg-background p-2 text-sm', internal && 'border-dashed border-warning')} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note (customer never sees it)
          </label>
          <Button size="sm" disabled={!body.trim()} loading={send.isPending} onClick={() => send.mutate()}>{internal ? 'Add note' : 'Reply as AI Call Sathi Support'}</Button>
        </div>
      </div>
    </div>
  );
}

export function AdminSupportPage() {
  const [status, setStatus] = React.useState<SupportStatus | ''>('open');
  const [selected, setSelected] = React.useState<string | null>(null);
  const list = useQuery({ queryKey: key('support', 'list', status), queryFn: ({ signal }) => api.get<SupportTicketDTO[]>(`/admin/support/tickets${status ? `?status=${status}` : ''}`, signal), refetchInterval: 30_000 });
  const current = selected ?? list.data?.[0]?.id ?? null;
  return (
    <div className="space-y-4">
      <PageHeader title="Support inbox" description="Priority-support plans and urgent tickets first." />
      <NativeSelect aria-label="Filter by status" className="w-48" value={status} onChange={(e) => (setStatus(e.target.value as SupportStatus | ''), setSelected(null))}>
        <option value="">All tickets</option>
        {SUPPORT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
      </NativeSelect>
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : list.data.length === 0 ? (
        <EmptyState icon={LifeBuoy} title="Inbox zero" description="No tickets with this status." />
      ) : (
        <Card className="grid min-h-[28rem] md:grid-cols-[320px_1fr]">
          <ul className="border-b md:border-b-0 md:border-r" aria-label="Tickets">
            {list.data.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => setSelected(t.id)} className={cn('w-full border-b px-3 py-2 text-left hover:bg-muted/50', current === t.id && 'bg-muted')}>
                  <span className="block truncate text-sm font-medium">#{t.number} {t.subject}</span>
                  <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    {t.organization.name} · {formatDateTime(t.lastMessageAt)}
                    <Badge variant={statusVariant(t.status)}>{t.status}</Badge>
                    {(t.priority === 'urgent' || t.priority === 'high') && <Badge variant="destructive">{t.priority}</Badge>}
                    {t.prioritySupport && <Badge variant="warning">priority</Badge>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div>{current && <StaffTicket key={current} id={current} />}</div>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ demo calls (VoxLead prospects)
const DEMO_STATUS_VARIANT: Record<string, 'success' | 'destructive' | 'secondary' | 'outline' | 'warning'> = {
  completed: 'success',
  simulated: 'success',
  failed: 'destructive',
  otp_sent: 'outline',
  verified: 'secondary',
  calling: 'warning',
  in_progress: 'warning',
};

export function AdminDemoCallsPage() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: key('demo-calls'), queryFn: ({ signal }) => api.get<AdminDemoCallDTO[]>('/admin/demo-calls', signal), refetchInterval: 30_000 });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/demo-calls/${id}`),
    onSuccess: () => (toast.success('Removed. That number can request a demo again.'), qc.invalidateQueries({ queryKey: key('demo-calls') })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="space-y-4">
      <PageHeader title="Demo calls" description="Visitors who asked for a demo call on the landing page — your own prospects. Use Reset on your own test requests to try the same number again today." />
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : list.data.length === 0 ? (
        <EmptyState icon={PhoneCall} title="No demo requests yet" description="Requests from the landing page appear here." />
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Requested</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Language</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Test</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="whitespace-nowrap">{formatDateTime(d.createdAt)}</TableCell>
                  <TableCell>{d.name ?? '—'}</TableCell>
                  <TableCell className="font-mono text-xs"><a className="text-primary hover:underline" href={`tel:${d.phone}`}>{d.phone}</a></TableCell>
                  <TableCell>{DEMO_LANGUAGE_INFO[d.language].label}</TableCell>
                  <TableCell>
                    <Badge variant={DEMO_STATUS_VARIANT[d.status] ?? 'outline'}>{d.status.replace('_', ' ')}</Badge>
                    {d.mode === 'simulated' && <Badge variant="outline" className="ml-1">preview</Badge>}
                    {d.error && <span className="block text-xs text-destructive">{d.error}</span>}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button size="sm" variant="ghost" aria-label={`Reset demo request for ${d.phone}`} loading={remove.isPending && remove.variables === d.id} onClick={() => remove.mutate(d.id)}>
                      Reset
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ subscriptions (read-only)
interface AdminSubscriptionRow {
  id: string;
  organizationId: string;
  organizationName: string;
  planKey: string;
  status: string;
  provider: string;
  environment: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  createdAt: string;
}

export function AdminSubscriptionsPage() {
  const list = useQuery({ queryKey: key('subscriptions'), queryFn: ({ signal }) => api.get<AdminSubscriptionRow[]>('/admin/billing/subscriptions', signal) });
  return (
    <div className="space-y-4">
      <PageHeader title="Subscriptions" description="AI Call Sathi subscription billing only. Customers pay their providers (calls, messages) directly." />
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Organization</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell">Provider</TableHead>
                <TableHead className="hidden md:table-cell">Renews / trial ends</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.map((s) => (
                <TableRow key={s.id}>
                  <TableCell><Link className="text-primary hover:underline" to={`/admin/organizations/${s.organizationId}`}>{s.organizationName}</Link></TableCell>
                  <TableCell className="capitalize">{s.planKey}</TableCell>
                  <TableCell><Badge variant="outline">{s.status}</Badge>{s.cancelAtPeriodEnd && <Badge variant="secondary" className="ml-1">cancels</Badge>}</TableCell>
                  <TableCell className="hidden md:table-cell">{s.provider} ({s.environment})</TableCell>
                  <TableCell className="hidden md:table-cell">{s.currentPeriodEnd ? formatDate(s.currentPeriodEnd) : s.trialEndsAt ? formatDate(s.trialEndsAt) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
