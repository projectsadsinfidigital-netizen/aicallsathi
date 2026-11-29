import { useQuery } from '@tanstack/react-query';
import type { ApiRequestLogDTO, DeveloperOverviewDTO } from '@voxlead/shared-types';
import { ExternalLink } from 'lucide-react';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

/** Developer console: API access, docs, request log and integration events. */
export function DeveloperPanel({ orgId }: { orgId: string }) {
  const B = `/organizations/${orgId}/developer`;
  const overview = useQuery({ queryKey: ['org', orgId, 'developer'], queryFn: ({ signal }) => api.get<DeveloperOverviewDTO>(B, signal) });
  const logs = useQuery({ queryKey: ['org', orgId, 'developer', 'logs'], queryFn: ({ signal }) => api.get<ApiRequestLogDTO[]>(`${B}/api-logs`, signal), refetchInterval: 30_000 });
  if (overview.error) return <ErrorState error={overview.error} onRetry={() => overview.refetch()} />;
  if (!overview.data) return <Skeleton className="h-40 w-full" />;
  const o = overview.data;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Public API</CardTitle>
          <CardDescription>
            Base URL <code>{o.publicApiBase}</code> · last 24 hours: {o.last24h.requests} request(s), {o.last24h.errors} error(s)
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {!o.apiAccess && <Alert variant="warning" title="Your plan does not include API access.">Keys can be created, but requests are refused until you upgrade.</Alert>}
          {o.docsUrl && (
            <a className="inline-flex items-center gap-1 text-sm text-primary hover:underline" href={o.docsUrl} target="_blank" rel="noreferrer">
              API reference <ExternalLink aria-hidden className="size-3" />
            </a>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Request log</CardTitle>
          <CardDescription>Latest 100 public API requests. Request bodies are never stored.</CardDescription>
        </CardHeader>
        <CardContent>
          {logs.error ? (
            <ErrorState error={logs.error} onRetry={() => logs.refetch()} />
          ) : !logs.data ? (
            <Skeleton className="h-24 w-full" />
          ) : logs.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Request</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Key</TableHead>
                  <TableHead className="text-right">ms</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.data.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(l.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{l.method} {l.path}</TableCell>
                    <TableCell><Badge variant={l.status >= 400 ? 'destructive' : 'success'}>{l.status}</Badge></TableCell>
                    <TableCell className="hidden md:table-cell">{l.apiKey ? `${l.apiKey.name} (${l.apiKey.prefix}…)` : 'Deleted key'}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.durationMs}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Integration events</CardTitle>
          <CardDescription>Connection tests, credential changes and provider errors (latest 50).</CardDescription>
        </CardHeader>
        <CardContent>
          {o.integrationEvents.length === 0 ? (
            <p className="text-sm text-muted-foreground">No events yet.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {o.integrationEvents.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{formatDateTime(e.createdAt)}</span>
                  <Badge variant={e.ok ? 'outline' : 'destructive'}>{e.eventType.replace(/_/g, ' ')}</Badge>
                  {e.accountName && <span>{e.accountName}</span>}
                  {e.message && <span className="text-muted-foreground">{e.message}</span>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
