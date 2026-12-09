import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TERMINAL_CALL_STATUSES, type CallDTO, type CallPageDTO, type CallStatus } from '@voxlead/shared-types';
import { ArrowLeft, FlaskConical, MessagesSquare, Phone, PhoneIncoming, PhoneOutgoing, Send } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';
import { ExtractionPanel } from '../agents/TestChat';

const base = (orgId: string) => `/organizations/${orgId}/calls`;
const isActive = (s: CallStatus) => !TERMINAL_CALL_STATUSES.includes(s);
const duration = (s: number | null) => (s == null ? '—' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

export function CallStatusBadge({ status }: { status: CallStatus }) {
  const v = status === 'completed' ? 'success' : isActive(status) ? 'warning' : status === 'failed' ? 'destructive' : 'secondary';
  return <Badge variant={v}>{status.replace('_', ' ')}</Badge>;
}

interface CallOptions {
  agents: Array<{ id: string; name: string; version: number; language: string }>;
  lines: Array<{ accountId: string; accountName: string; provider: string; environment: string; numberId: string; e164: string; friendlyName: string | null }>;
}

/** "Call" button for a lead: choose agent + line, confirm consent, then go to the live call page. */
export function StartCallButton({ orgId, leadId, disabled }: { orgId: string; leadId: string; disabled?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const options = useQuery({ queryKey: ['org', orgId, 'calls', 'options'], queryFn: ({ signal }) => api.get<CallOptions>(`${base(orgId)}/options`, signal), enabled: open });
  const [agentId, setAgentId] = React.useState('');
  const [line, setLine] = React.useState('');
  const [consent, setConsent] = React.useState(false);
  const chosen = options.data?.lines.find((l) => l.numberId === line);
  const start = useMutation({
    mutationFn: () => api.post<CallDTO>(base(orgId), { leadId, agentId, providerAccountId: chosen!.accountId, fromNumberId: chosen!.numberId, consentConfirmed: consent }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['org', orgId] });
      setOpen(false);
      navigate(`/o/${orgId}/calls/${c.id}`);
    },
  });
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={disabled}>
        <Phone aria-hidden /> Call
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Call this lead with an AI agent</DialogTitle>
            <DialogDescription>The call starts only when you click Start call. Simulator lines make no real call.</DialogDescription>
          </DialogHeader>
          {start.error && <Alert variant="destructive" title={errorMessage(start.error)} />}
          {options.data && (options.data.agents.length === 0 || options.data.lines.length === 0) && (
            <Alert variant="warning" title="Not ready to call yet">
              {options.data.agents.length === 0 ? 'Publish an agent in AI Agent Studio. ' : ''}
              {options.data.lines.length === 0 ? 'Connect a calling line in Integrations (the AI Call Sathi Simulator works without an account).' : ''}
            </Alert>
          )}
          <div className="grid gap-4">
            <FormField id="call-agent" label="AI agent">
              <NativeSelect value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">Choose a published agent</option>
                {options.data?.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} (v{a.version}, {a.language})
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id="call-line" label="Call from">
              <NativeSelect value={line} onChange={(e) => setLine(e.target.value)}>
                <option value="">Choose a line</option>
                {options.data?.lines.map((l) => (
                  <option key={l.numberId} value={l.numberId}>
                    {l.e164} — {l.accountName} [{l.environment}]
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {chosen?.provider === 'twilio' && (
              <p className="text-xs text-muted-foreground">
                Twilio trial accounts can only call verified numbers in your sign-up country. Calls use Twilio speech recognition and voice; English agents only for now.
              </p>
            )}
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
              <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              I confirm this person has agreed to be contacted by phone. This is recorded with the call.
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!agentId || !chosen || !consent} loading={start.isPending} onClick={() => start.mutate()}>
              Start call
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CallsTable({ data }: { data: CallPageDTO }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Lead</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="hidden md:table-cell">Agent</TableHead>
          <TableHead className="hidden md:table-cell">Outcome</TableHead>
          <TableHead className="text-right">Duration</TableHead>
          <TableHead className="hidden lg:table-cell">When</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.items.map((c) => (
          <TableRow key={c.id}>
            <TableCell>
              <Link to={`../calls/${c.id}`} className="flex items-center gap-2 font-medium hover:underline">
                {c.direction === 'inbound' ? <PhoneIncoming className="size-4" aria-label="Inbound" /> : <PhoneOutgoing className="size-4" aria-label="Outbound" />}
                {c.lead?.name ?? c.toNumber ?? 'Unknown'}
              </Link>
              {c.environment !== 'live' && <span className="text-[10px] uppercase text-muted-foreground">{c.environment === 'mock' ? 'simulated' : 'sandbox'}</span>}
            </TableCell>
            <TableCell>
              <CallStatusBadge status={c.status} />
            </TableCell>
            <TableCell className="hidden md:table-cell">{c.agent?.name ?? '—'}</TableCell>
            <TableCell className="hidden md:table-cell">{c.disposition?.replace(/_/g, ' ') ?? '—'}</TableCell>
            <TableCell className="text-right tabular-nums">{duration(c.durationSeconds)}</TableCell>
            <TableCell className="hidden lg:table-cell">{formatDateTime(c.createdAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function CallsPage({ conversations = false }: { conversations?: boolean }) {
  const { orgId } = useCurrentMembership();
  const [filter, setFilter] = React.useState(conversations ? 'ended' : '');
  const [page, setPage] = React.useState(1);
  const qs = new URLSearchParams({ page: String(page), pageSize: '25', ...(filter ? { status: filter } : {}), ...(conversations ? { hasTranscript: 'true' } : {}) }).toString();
  const calls = useQuery({ queryKey: ['org', orgId, 'calls', qs], queryFn: ({ signal }) => api.get<CallPageDTO>(`${base(orgId)}?${qs}`, signal), refetchInterval: 10_000 });
  const pages = calls.data ? Math.max(1, Math.ceil(calls.data.total / calls.data.pageSize)) : 1;
  return (
    <div className="space-y-4">
      <PageHeader
        title={conversations ? 'Conversations' : 'Calls'}
        description={conversations ? 'Transcripts, summaries and extracted details from AI calls.' : 'AI calls with provider-confirmed status. Start a call from a lead.'}
        actions={
          !conversations && (
            <NativeSelect aria-label="Filter" value={filter} onChange={(e) => (setFilter(e.target.value), setPage(1))} className="w-40">
              <option value="">All calls</option>
              <option value="active">In progress</option>
              <option value="ended">Ended</option>
            </NativeSelect>
          )
        }
      />
      <Card>
        <CardContent className="p-0">
          {calls.error ? (
            <div className="p-6">
              <ErrorState error={calls.error} onRetry={() => calls.refetch()} />
            </div>
          ) : !calls.data ? (
            <TableSkeleton />
          ) : calls.data.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={conversations ? MessagesSquare : Phone}
                title={conversations ? 'No conversations yet' : 'No calls yet'}
                description="Open a lead and click Call. Use the AI Call Sathi Simulator line to try it without a phone."
              />
            </div>
          ) : conversations ? (
            <ul className="divide-y">
              {calls.data.items.map((c) => (
                <li key={c.id} className="p-4">
                  <Link to={`../calls/${c.id}`} className="font-medium hover:underline">
                    {c.lead?.name ?? c.toNumber}
                  </Link>{' '}
                  <span className="text-xs text-muted-foreground">
                    {formatDateTime(c.createdAt)} · {c.agent?.name} · {c.disposition?.replace(/_/g, ' ')}
                  </span>
                  <p className="mt-1 text-sm text-muted-foreground">{c.summary}</p>
                </li>
              ))}
            </ul>
          ) : (
            <CallsTable data={calls.data} />
          )}
        </CardContent>
      </Card>
      {calls.data && pages > 1 && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

export function ConversationsPage() {
  return <CallsPage conversations />;
}

export function CallDetailPage() {
  const { callId = '' } = useParams();
  const { membership, orgId } = useCurrentMembership();
  const qc = useQueryClient();
  const call = useQuery({
    queryKey: ['org', orgId, 'calls', 'detail', callId],
    queryFn: ({ signal }) => api.get<CallDTO>(`${base(orgId)}/${callId}`, signal),
    refetchInterval: (q) => (q.state.data && isActive(q.state.data.status) && q.state.data.provider !== 'mock' ? 3000 : false),
  });
  const [text, setText] = React.useState('');
  const bottom = React.useRef<HTMLDivElement>(null);
  const update = (c: CallDTO) => qc.setQueryData(['org', orgId, 'calls', 'detail', callId], c);
  const say = useMutation({ mutationFn: (t: string) => api.post<CallDTO>(`${base(orgId)}/${callId}/simulate`, { text: t }), onSuccess: (c) => (update(c), setText('')), onError: (e) => toast.error(errorMessage(e)) });
  const end = useMutation({ mutationFn: (outcome: string) => api.post<CallDTO>(`${base(orgId)}/${callId}/simulate/end`, { outcome }), onSuccess: update, onError: (e) => toast.error(errorMessage(e)) });
  React.useEffect(() => {
    void bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [call.data?.transcript.length]);

  if (call.error) return <ErrorState error={call.error} onRetry={() => call.refetch()} />;
  if (!call.data) return <Skeleton className="h-96 w-full" />;
  const c = call.data;
  const simulating = c.provider === 'mock' && c.status === 'in_progress' && can(membership, 'calls.make');

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/calls`}>
          <ArrowLeft aria-hidden /> Calls
        </Link>
      </Button>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{c.lead ? <Link to={`/o/${orgId}/leads/${c.lead.id}`} className="hover:underline">{c.lead.name}</Link> : c.toNumber}</h1>
        <CallStatusBadge status={c.status} />
        <Badge variant={c.environment === 'live' ? 'destructive' : 'outline'}>{c.environment === 'mock' ? 'simulated' : c.environment}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {c.direction} · {c.fromNumber} → {c.toNumber} · agent {c.agent?.name} v{c.agentVersion} · {duration(c.durationSeconds)} · consent: {c.consentReference.replace('_', ' ')}
      </p>
      {c.provider === 'mock' && <Alert variant="warning" title="SIMULATED call — no phone call is made. You play the person being called." />}
      {c.failureReason && <Alert variant="destructive" title="The provider could not place this call">{c.failureReason}</Alert>}
      {isActive(c.status) && c.provider !== 'mock' && <Alert variant="info" title="Live status from the provider — this page updates automatically." />}

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader>
            <CardTitle>Transcript</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="max-h-[28rem] space-y-2 overflow-y-auto" aria-live="polite">
              {c.transcript.length === 0 && <p className="text-sm text-muted-foreground">Nothing said yet.</p>}
              {c.transcript.map((t, i) => (
                <div key={i} className={cn('flex', t.role === 'caller' ? 'justify-end' : 'justify-start')}>
                  <div className={cn('max-w-[85%] rounded-lg px-3 py-2 text-sm', t.role === 'caller' ? 'bg-primary text-primary-foreground' : 'bg-muted')}>
                    <span className="block text-[10px] uppercase opacity-60">{t.role === 'caller' ? (c.direction === 'inbound' ? 'Caller' : 'Lead') : 'AI agent'}</span>
                    {t.text}
                  </div>
                </div>
              ))}
              <div ref={bottom} />
            </div>
            {simulating && (
              <div className="mt-3 space-y-2 border-t pt-3">
                <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), text.trim() && say.mutate(text.trim()))}>
                  <Input aria-label="What the lead says" placeholder="Reply as the lead…" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
                  <Button type="submit" size="icon" aria-label="Send" loading={say.isPending} disabled={!text.trim()}>
                    <Send />
                  </Button>
                </form>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <FlaskConical className="size-3.5" aria-hidden /> End the simulated call as:
                  {['completed', 'no_answer', 'busy', 'failed'].map((o) => (
                    <Button key={o} size="sm" variant="outline" onClick={() => end.mutate(o)}>
                      {o.replace('_', ' ')}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Result</CardTitle>
            </CardHeader>
            <CardContent>
              {c.extraction ? <ExtractionPanel e={c.extraction} /> : <p className="text-sm text-muted-foreground">{c.summary ?? 'Available when the call ends.'}</p>}
              {c.recordingRef && <p className="mt-2 text-xs text-muted-foreground">Recording kept in your provider account: {c.recordingRef}</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Status history</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="space-y-1 text-xs">
                {c.events.map((e) => (
                  <li key={e.id} className="flex justify-between gap-2">
                    <span>
                      {e.eventType} <span className="text-muted-foreground">({e.source})</span>
                    </span>
                    <span className="text-muted-foreground">{formatDateTime(e.createdAt)}</span>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
