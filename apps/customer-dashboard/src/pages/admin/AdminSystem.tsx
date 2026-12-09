import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SystemJobStatusDTO, SystemStatusDTO } from '@voxlead/shared-types';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardContent, CardHeader, CardTitle, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

const KEY = ['admin', 'system'];
const CHECK_VARIANT = { ok: 'success', warn: 'warning', fail: 'destructive' } as const;
const CHECK_LABEL = { ok: 'OK', warn: 'Check', fail: 'Fix' } as const;

const mb = (bytes: number | null) => (bytes == null ? '—' : bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);
function duration(s: number) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

function Stat({ title, value, hint, alert }: { title: string; value: React.ReactNode; hint?: string; alert?: boolean }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{title}</p>
        <p className={`text-2xl font-semibold tabular-nums ${alert ? 'text-destructive' : ''}`}>{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function JobRow({ name, job, note }: { name: string; job: SystemJobStatusDTO; note: string }) {
  return (
    <TableRow>
      <TableCell>
        <p className="font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">{note}</p>
      </TableCell>
      <TableCell>{job.lastRunAt ? formatDateTime(job.lastRunAt) : 'Not run yet'}</TableCell>
      <TableCell className="tabular-nums">{job.runs} / {job.failures} failed</TableCell>
      <TableCell className="text-xs">
        {job.lastError ? <span className="text-destructive">{job.lastError}</span> : job.lastResult ? Object.entries(job.lastResult).map(([k, v]) => `${k}: ${v}`).join(' · ') : '—'}
      </TableCell>
    </TableRow>
  );
}

/** Superadmin → System: instance health, jobs, backlog and pilot-readiness checks. */
export function AdminSystemPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: ({ signal }) => api.get<SystemStatusDTO>('/admin/system', signal), refetchInterval: 30_000 });
  const retention = useMutation({
    mutationFn: () => api.post<{ deleted: Record<string, number> }>('/admin/system/retention/run'),
    onSuccess: (r) => (toast.success(`Retention done: ${Object.values(r.deleted).reduce((a, b) => a + b, 0)} expired rows deleted.`), qc.invalidateQueries({ queryKey: KEY })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const s = q.data;
  const r = s.requests;
  const problems = s.checks.filter((c) => c.status === 'fail').length;
  const b = s.backlog;
  return (
    <div className="space-y-4">
      <PageHeader
        title="System"
        description="Health of the API instance answering this page. Request counts reset when it restarts."
        actions={<Button variant="outline" size="sm" onClick={() => q.refetch()} loading={q.isFetching}><RefreshCw aria-hidden /> Refresh</Button>}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat title="Database" value={s.database.ok ? 'Up' : 'Down'} alert={!s.database.ok} hint={s.database.ok ? `${s.database.latencyMs} ms · ${mb(s.database.sizeBytes)}` : 'Not reachable'} />
        <Stat title="Uptime" value={duration(s.instance.uptimeSeconds)} hint={`${s.instance.version ?? 'no version set'} · ${s.instance.nodeEnv} · Node ${s.instance.nodeVersion}`} />
        <Stat title="Requests" value={r.total} hint={`${r.byClass['5xx']} server errors · ${r.byClass['4xx']} rejected · ${r.rateLimited} rate-limited`} alert={r.byClass['5xx'] > 0} />
        <Stat title="Latency p50 / p95 / p99" value={r.latencyMs.p50 == null ? '—' : `${r.latencyMs.p50} / ${r.latencyMs.p95} / ${r.latencyMs.p99}`} hint={`ms · last ${r.latencyMs.samples} requests · memory ${mb(s.instance.memory.rssBytes)}`} />
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Pilot readiness {problems > 0 && <Badge variant="destructive" className="ml-2">{problems} to fix</Badge>}</CardTitle></CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableBody>
              {s.checks.map((c) => (
                <TableRow key={c.key}>
                  <TableCell className="w-24"><Badge variant={CHECK_VARIANT[c.status]}>{CHECK_LABEL[c.status]}</Badge></TableCell>
                  <TableCell className="font-medium">{c.label}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{c.detail}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {b && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat title="Workflow events waiting" value={b.pendingAutomationEvents} hint={`${b.staleAutomationEvents} older than 10 minutes`} alert={b.staleAutomationEvents > 0} />
          <Stat title="Overdue workflow runs" value={b.overdueWorkflowExecutions} hint={`${b.failedWorkflowExecutions24h} failed in 24 h`} alert={b.overdueWorkflowExecutions > 0} />
          <Stat title="Active calls" value={b.activeCalls} hint={`${b.failedCalls24h} failed in 24 h`} />
          <Stat title="Failed messages (24 h)" value={b.failedMessages24h} />
        </div>
      )}

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle className="text-base">Background jobs</CardTitle>
          <Button size="sm" variant="outline" loading={retention.isPending} onClick={() => retention.mutate()}>Run retention now</Button>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow><TableHead>Job</TableHead><TableHead>Last run</TableHead><TableHead>Runs</TableHead><TableHead>Last result</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              <JobRow name="Automation scheduler" job={s.jobs.scheduler} note="Campaign dialing and workflow steps, every 15 s." />
              <JobRow name="Data retention" job={s.jobs.retention} note="Daily: API request log 30 d, processed workflow events 30 d, website analytics 13 months." />
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Recent server errors</CardTitle></CardHeader>
          <CardContent className="p-0">
            {s.recentErrors.length === 0 ? (
              <p className="px-6 pb-6 text-sm text-muted-foreground">None since this instance started.</p>
            ) : (
              <Table>
                <TableBody>
                  {s.recentErrors.map((e) => (
                    <TableRow key={e.requestId + e.at}>
                      <TableCell className="whitespace-nowrap text-xs">{formatDateTime(e.at)}</TableCell>
                      <TableCell className="font-mono text-xs">{e.method} {e.path} → {e.status}<span className="block text-muted-foreground">request {e.requestId}</span></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Largest tables</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableBody>
                {s.database.largestTables.map((t) => (
                  <TableRow key={t.name}>
                    <TableCell className="font-mono text-xs">{t.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{mb(t.bytes)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">~{t.approxRows.toLocaleString()} rows</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
