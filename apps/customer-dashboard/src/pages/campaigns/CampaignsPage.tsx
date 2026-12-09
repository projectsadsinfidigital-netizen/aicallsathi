import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SUGGESTED_CALLING_WINDOWS, type CampaignDTO, type CampaignLeadDTO, type CampaignStatus } from '@voxlead/shared-types';
import { ArrowLeft, Megaphone, OctagonX, Pause, Play, Plus, Square } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useCrmConfig } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

const base = (orgId: string) => `/organizations/${orgId}/campaigns`;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

interface CallOptions {
  agents: Array<{ id: string; name: string; version: number; language: string }>;
  lines: Array<{ accountId: string; accountName: string; provider: string; environment: string; numberId: string; e164: string }>;
}

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const v = status === 'running' ? 'success' : status === 'paused' || status === 'scheduled' ? 'warning' : status === 'stopped' ? 'destructive' : 'secondary';
  return <Badge variant={v}>{status}</Badge>;
}

function NewCampaignDialog({ orgId, open, onOpenChange }: { orgId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { membership } = useCurrentMembership();
  const navigate = useNavigate();
  const options = useQuery({ queryKey: ['org', orgId, 'calls', 'options'], queryFn: ({ signal }) => api.get<CallOptions>(`/organizations/${orgId}/calls/options`, signal), enabled: open });
  const country = membership?.organization.countryCode ?? 'IN';
  const suggested = SUGGESTED_CALLING_WINDOWS[country] ?? SUGGESTED_CALLING_WINDOWS.IN!;
  const [f, setF] = React.useState({
    name: '', agentId: '', line: '', countryCode: country, timezone: membership?.organization.defaultTimezone ?? 'Asia/Kolkata',
    windowStart: suggested.start, windowEnd: suggested.end, windowDays: [1, 2, 3, 4, 5, 6], maxAttempts: 3, retryDelayMinutes: 240, concurrency: 1,
  });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const line = options.data?.lines.find((l) => l.numberId === f.line);
  const create = useMutation({
    mutationFn: () => {
      const { line: _l, ...rest } = f;
      return api.post<CampaignDTO>(base(orgId), { ...rest, providerAccountId: line!.accountId, fromNumberId: line!.numberId });
    },
    onSuccess: (c) => navigate(`/o/${orgId}/campaigns/${c.id}`),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New campaign</DialogTitle>
          <DialogDescription>Campaigns are created as drafts and never dial until you press Start.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <div className="grid max-h-[60vh] gap-3 overflow-y-auto pr-1">
          <FormField id="cp-name" label="Name">
            <Input value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />
          </FormField>
          <FormField id="cp-agent" label="AI agent">
            <NativeSelect value={f.agentId} onChange={(e) => set({ agentId: e.target.value })}>
              <option value="">Choose a published agent</option>
              {options.data?.agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name} (v{a.version})</option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="cp-line" label="Call from">
            <NativeSelect value={f.line} onChange={(e) => set({ line: e.target.value })}>
              <option value="">Choose a line</option>
              {options.data?.lines.map((l) => (
                <option key={l.numberId} value={l.numberId}>{l.e164} — {l.accountName} [{l.environment}]</option>
              ))}
            </NativeSelect>
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="cp-country" label="Country (ISO)">
              <Input value={f.countryCode} maxLength={2} onChange={(e) => set({ countryCode: e.target.value.toUpperCase() })} />
            </FormField>
            <FormField id="cp-tz" label="Timezone">
              <Input value={f.timezone} onChange={(e) => set({ timezone: e.target.value })} />
            </FormField>
            <FormField id="cp-ws" label="Calling window from">
              <Input type="time" value={f.windowStart} onChange={(e) => set({ windowStart: e.target.value })} />
            </FormField>
            <FormField id="cp-we" label="to">
              <Input type="time" value={f.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} />
            </FormField>
          </div>
          <p className="text-xs text-muted-foreground">
            {(SUGGESTED_CALLING_WINDOWS[f.countryCode] ?? suggested).note} Suggested defaults are a starting point, not legal advice — confirm the rules that apply to you.
          </p>
          <div className="flex flex-wrap gap-2 text-sm">
            {DAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={f.windowDays.includes(i + 1)}
                  onChange={(e) => set({ windowDays: e.target.checked ? [...f.windowDays, i + 1].sort() : f.windowDays.filter((x) => x !== i + 1) })}
                />
                {d}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-3">
            <FormField id="cp-max" label="Max attempts">
              <Input type="number" min={1} max={10} value={f.maxAttempts} onChange={(e) => set({ maxAttempts: Number(e.target.value) || 1 })} />
            </FormField>
            <FormField id="cp-retry" label="Retry after (min)">
              <Input type="number" min={15} max={10080} value={f.retryDelayMinutes} onChange={(e) => set({ retryDelayMinutes: Number(e.target.value) || 15 })} />
            </FormField>
            <FormField id="cp-conc" label="Concurrent calls">
              <Input type="number" min={1} max={20} value={f.concurrency} onChange={(e) => set({ concurrency: Number(e.target.value) || 1 })} />
            </FormField>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!f.name || !f.agentId || !line || !f.windowDays.length} loading={create.isPending} onClick={() => create.mutate()}>
            Create draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EmergencyStopButton({ orgId }: { orgId: string }) {
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const qc = useQueryClient();
  const stop = useMutation({
    mutationFn: () => api.post<{ stopped: number }>(`${base(orgId)}/emergency-stop`, { reason: reason || undefined }),
    onSuccess: (r) => {
      toast.success(`Stopped ${r.stopped} campaign(s)`);
      qc.invalidateQueries({ queryKey: ['org', orgId, 'campaigns'] });
      setOpen(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <>
      <Button variant="destructive" onClick={() => setOpen(true)}>
        <OctagonX aria-hidden /> Emergency stop
      </Button>
      <ConfirmDialog open={open} onOpenChange={setOpen} title="Stop all campaigns now?" description="Every running, scheduled, paused and draft campaign is stopped and its queued leads released. Calls already connected finish normally." confirmLabel="Stop everything" destructive loading={stop.isPending} onConfirm={() => stop.mutate()}>
        <FormField id="es-reason" label="Reason (optional)">
          <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </FormField>
      </ConfirmDialog>
    </>
  );
}

export function CampaignsPage() {
  const { orgId, membership } = useCurrentMembership();
  const [open, setOpen] = React.useState(false);
  const list = useQuery({ queryKey: ['org', orgId, 'campaigns'], queryFn: ({ signal }) => api.get<CampaignDTO[]>(base(orgId), signal), refetchInterval: 15_000 });
  const manage = can(membership, 'campaigns.manage');
  return (
    <div className="space-y-4">
      <PageHeader
        title="Campaigns"
        description="Calling campaigns with calling windows, retries and a compliance check before every call. Nothing dials until you start a campaign."
        actions={
          manage && (
            <div className="flex gap-2">
              <EmergencyStopButton orgId={orgId} />
              <Button onClick={() => setOpen(true)}>
                <Plus aria-hidden /> New campaign
              </Button>
            </div>
          )
        }
      />
      <Card>
        <CardContent className="p-0">
          {list.error ? (
            <div className="p-6"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div>
          ) : !list.data ? (
            <TableSkeleton />
          ) : list.data.length === 0 ? (
            <div className="p-6"><EmptyState icon={Megaphone} title="No campaigns yet" description="Create a draft, add leads, then start it. Use the AI Call Sathi Simulator line to try it without real calls." /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Progress</TableHead>
                  <TableHead>Window</TableHead>
                  <TableHead>Agent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link to={c.id} className="font-medium hover:underline">{c.name}</Link>
                    </TableCell>
                    <TableCell><CampaignStatusBadge status={c.status} /></TableCell>
                    <TableCell className="text-sm">{c.stats.completed + c.stats.failed + c.stats.skipped}/{c.stats.total} done · {c.stats.calls} calls</TableCell>
                    <TableCell className="text-sm">{c.windowStart}–{c.windowEnd} {c.timezone}</TableCell>
                    <TableCell className="text-sm">{c.agent?.name ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {open && <NewCampaignDialog orgId={orgId} open={open} onOpenChange={setOpen} />}
    </div>
  );
}

function AddLeadsDialog({ orgId, campaignId, open, onOpenChange }: { orgId: string; campaignId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const config = useCrmConfig(orgId);
  const qc = useQueryClient();
  const [stageIds, setStageIds] = React.useState<string[]>([]);
  const [tagId, setTagId] = React.useState('');
  const add = useMutation({
    mutationFn: () => api.post<{ added: number; matched: number }>(`${base(orgId)}/${campaignId}/leads`, { filter: { stageIds: stageIds.length ? stageIds : undefined, tagId: tagId || undefined } }),
    onSuccess: (r) => {
      toast.success(`Added ${r.added} lead(s)${r.matched > r.added ? ` (${r.matched - r.added} already in the campaign)` : ''}`);
      qc.invalidateQueries({ queryKey: ['org', orgId, 'campaigns'] });
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add leads</DialogTitle>
          <DialogDescription>Adding leads never calls them. Each lead is checked for consent, suppression and Do Not Contact right before its call.</DialogDescription>
        </DialogHeader>
        {add.error && <Alert variant="destructive" title={errorMessage(add.error)} />}
        <div className="space-y-3">
          <div>
            <p className="mb-1 text-sm font-medium">Pipeline stages</p>
            <div className="flex flex-wrap gap-3 text-sm">
              {config.data?.stages.map((s) => (
                <label key={s.id} className="flex items-center gap-1">
                  <input type="checkbox" checked={stageIds.includes(s.id)} onChange={(e) => setStageIds(e.target.checked ? [...stageIds, s.id] : stageIds.filter((x) => x !== s.id))} />
                  {s.name}
                </label>
              ))}
            </div>
          </div>
          <FormField id="al-tag" label="Tag (optional)">
            <NativeSelect value={tagId} onChange={(e) => setTagId(e.target.value)}>
              <option value="">Any tag</option>
              {config.data?.tags.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </NativeSelect>
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!stageIds.length && !tagId} loading={add.isPending} onClick={() => add.mutate()}>Add matching leads</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CampaignDetailPage() {
  const { orgId, membership } = useCurrentMembership();
  const { campaignId = '' } = useParams();
  const qc = useQueryClient();
  const [adding, setAdding] = React.useState(false);
  const [confirmStop, setConfirmStop] = React.useState(false);
  const c = useQuery({ queryKey: ['org', orgId, 'campaigns', campaignId], queryFn: ({ signal }) => api.get<CampaignDTO>(`${base(orgId)}/${campaignId}`, signal), refetchInterval: 10_000 });
  const leads = useQuery({ queryKey: ['org', orgId, 'campaigns', campaignId, 'leads'], queryFn: ({ signal }) => api.get<CampaignLeadDTO[]>(`${base(orgId)}/${campaignId}/leads`, signal), refetchInterval: 10_000 });
  const act = useMutation({
    mutationFn: (action: 'start' | 'pause' | 'resume' | 'stop') => api.post<CampaignDTO>(`${base(orgId)}/${campaignId}/${action}`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org', orgId, 'campaigns'] });
      setConfirmStop(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (c.error) return <ErrorState error={c.error} onRetry={() => c.refetch()} />;
  if (!c.data) return <TableSkeleton />;
  const d = c.data;
  const manage = can(membership, 'campaigns.manage');
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/campaigns`}><ArrowLeft aria-hidden /> Campaigns</Link>
      </Button>
      <PageHeader
        title={d.name}
        description={`${d.agent?.name ?? 'No agent'} · ${d.fromNumber?.e164 ?? ''} [${d.environment ?? ''}] · ${d.windowStart}–${d.windowEnd} ${d.timezone} · ${d.maxAttempts} attempts, retry after ${d.retryDelayMinutes} min · ${d.concurrency} at a time`}
        actions={
          manage && (
            <div className="flex flex-wrap gap-2">
              {!['completed', 'stopped'].includes(d.status) && <Button variant="outline" onClick={() => setAdding(true)}><Plus aria-hidden /> Add leads</Button>}
              {d.status === 'draft' && <Button loading={act.isPending} onClick={() => act.mutate('start')}><Play aria-hidden /> Start</Button>}
              {(d.status === 'running' || d.status === 'scheduled') && <Button variant="outline" loading={act.isPending} onClick={() => act.mutate('pause')}><Pause aria-hidden /> Pause</Button>}
              {d.status === 'paused' && <Button loading={act.isPending} onClick={() => act.mutate('resume')}><Play aria-hidden /> Resume</Button>}
              {!['completed', 'stopped'].includes(d.status) && <Button variant="destructive" onClick={() => setConfirmStop(true)}><Square aria-hidden /> Stop</Button>}
            </div>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <CampaignStatusBadge status={d.status} />
        {d.stopReason && <span className="text-muted-foreground">{d.stopReason}</span>}
        {(['pending', 'in_progress', 'retry_wait', 'completed', 'failed', 'skipped', 'stopped'] as const).map((k) => (
          <Badge key={k} variant="outline">{k.replace('_', ' ')}: {d.stats[k]}</Badge>
        ))}
        <Badge variant="outline">calls: {d.stats.calls}</Badge>
      </div>
      {d.environment === 'mock' && <Alert variant="info" title="Simulator line">Calls play out automatically with simulated answers, no-answers and busy signals. No real phone calls are made.</Alert>}
      <Card>
        <CardHeader><CardTitle>Leads</CardTitle></CardHeader>
        <CardContent className="p-0">
          {!leads.data ? (
            <TableSkeleton />
          ) : leads.data.length === 0 ? (
            <div className="p-6"><EmptyState icon={Megaphone} title="No leads yet" description="Add leads by stage or tag." /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Lead</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Next / outcome</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leads.data.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell>
                      <Link to={`/o/${orgId}/leads/${l.leadId}`} className="font-medium hover:underline">{l.leadName}</Link>
                      <div className="text-xs text-muted-foreground">{l.phone}</div>
                    </TableCell>
                    <TableCell><Badge variant={l.status === 'completed' ? 'success' : l.status === 'skipped' || l.status === 'failed' ? 'destructive' : 'secondary'}>{l.status.replace('_', ' ')}</Badge></TableCell>
                    <TableCell>{l.attempts}/{d.maxAttempts}</TableCell>
                    <TableCell className="text-sm">
                      {l.skipReasons.length ? <span className="text-destructive">{l.skipReasons.join('; ')}</span> : l.nextAttemptAt && l.status === 'retry_wait' ? `Retry ${formatDateTime(l.nextAttemptAt)}` : l.lastOutcome?.replace(/_/g, ' ') ?? '—'}
                      {l.lastCallId && <> · <Link className="underline" to={`/o/${orgId}/calls/${l.lastCallId}`}>call</Link></>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {adding && <AddLeadsDialog orgId={orgId} campaignId={campaignId} open={adding} onOpenChange={setAdding} />}
      <ConfirmDialog open={confirmStop} onOpenChange={setConfirmStop} title="Stop this campaign?" description="Queued leads are released and the campaign cannot be restarted." confirmLabel="Stop campaign" destructive loading={act.isPending} onConfirm={() => act.mutate('stop')} />
    </div>
  );
}
