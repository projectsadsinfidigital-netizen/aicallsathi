import { useQuery } from '@tanstack/react-query';
import type { ReportDTO } from '@voxlead/shared-types';
import { BarChart3 } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/app/AppShell';
import { Card, CardContent, CardHeader, CardTitle, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api } from '@/lib/api';

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');
const label = (s: string) => s.replace(/_/g, ' ');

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

type Cell = React.ReactNode;
function DataTable({ title, head, rows, empty = 'No data in this period.' }: { title: string; head: string[]; rows: Array<{ key: string; cells: Cell[] }>; empty?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <Table aria-label={title}>
            <TableHeader>
              <TableRow>{head.map((h, i) => <TableHead key={h} className={i ? 'text-right' : undefined}>{h}</TableHead>)}</TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.key}>
                  {r.cells.map((c, i) => <TableCell key={i} className={i ? 'text-right tabular-nums' : 'capitalize'}>{c}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export function ReportsPage() {
  const { membership, orgId } = useCurrentMembership();
  const allowed = can(membership, 'reports.read');
  const [days, setDays] = React.useState(30);
  const q = useQuery({ queryKey: ['org', orgId, 'reports', days], queryFn: ({ signal }) => api.get<ReportDTO>(`/organizations/${orgId}/reports?days=${days}`, signal), enabled: allowed });
  if (!allowed) {
    return (
      <>
        <PageHeader title="Reports" />
        <EmptyState icon={BarChart3} title="Reports are restricted" description="Ask an owner or admin for access." />
      </>
    );
  }
  const r = q.data;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Reports"
        description="Lead sources, pipeline, calls, agents, campaigns and messaging. Counts include only records you can see."
        actions={
          <NativeSelect aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </NativeSelect>
        }
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !r ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat title="New leads" value={r.leads.total} hint={`${r.leads.won} won · ${r.leads.lost} lost`} />
            <Stat title="Calls" value={r.calls.total} hint={`${pct(r.calls.connected, r.calls.total)} connected`} />
            <Stat title="Talk time" value={`${r.calls.totalMinutes} min`} />
            <Stat title="Appointments" value={r.appointments.booked} hint={`${r.appointments.cancelled} cancelled`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <DataTable
              title="Leads by source"
              head={['Source', 'Leads', 'Won', 'Win rate']}
              rows={r.leads.bySource.map((s) => ({ key: s.source, cells: [s.source, s.leads, s.won, pct(s.won, s.leads)] }))}
            />
            <DataTable title="Leads by stage" head={['Stage', 'Leads']} rows={r.leads.byStage.map((s) => ({ key: s.stage, cells: [s.stage, s.leads] }))} />
            <DataTable
              title="Agent performance"
              head={['Agent', 'Calls', 'Connected', 'Avg. talk']}
              rows={r.calls.byAgent.map((a) => ({ key: a.agentId ?? 'none', cells: [a.agentId ? <Link className="text-primary hover:underline" to={`/o/${orgId}/agents/${a.agentId}`}>{a.name}</Link> : a.name, a.calls, pct(a.connected, a.calls), `${Math.floor(a.avgSeconds / 60)}m ${a.avgSeconds % 60}s`] }))}
            />
            <DataTable title="Call outcomes" head={['Outcome', 'Calls']} rows={r.calls.byOutcome.map((o) => ({ key: o.outcome, cells: [label(o.outcome), o.calls] }))} />
            <DataTable
              title="Campaigns"
              head={['Campaign', 'Leads', 'Completed', 'Attempts']}
              rows={r.campaigns.map((c) => ({ key: c.id, cells: [<Link className="text-primary hover:underline" to={`/o/${orgId}/campaigns/${c.id}`}>{c.name}</Link>, c.leads, `${c.completed} (${pct(c.completed, c.leads)})`, c.attempts] }))}
            />
            <DataTable
              title="Messages"
              head={['Channel', 'Sent', 'Received', 'Failed']}
              rows={r.messages.byChannel.map((m) => ({ key: m.channel, cells: [m.channel === 'sms' ? 'SMS' : m.channel, m.outbound, m.inbound, m.failed] }))}
            />
          </div>
        </>
      )}
    </div>
  );
}
