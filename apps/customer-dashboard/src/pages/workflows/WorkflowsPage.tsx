import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CONDITION_FIELDS,
  CONDITION_OPS,
  WORKFLOW_ACTIONS,
  WORKFLOW_TRIGGERS,
  type MessageChannel,
  type MessageTemplateDTO,
  type MessagingOptionsDTO,
  type WorkflowAction,
  type WorkflowDTO,
  type WorkflowExecutionDTO,
  type WorkflowStep,
} from '@voxlead/shared-types';
import { ArrowLeft, Copy, GitBranch, Pause, Play, Plus, Trash2, Upload, Workflow } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useCrmConfig, useMembers } from '@/hooks/use-crm';
import { useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

const base = (orgId: string) => `/organizations/${orgId}/workflows`;
const triggerLabel = (t: string) => WORKFLOW_TRIGGERS.find((x) => x.type === t)?.label ?? t;
const newId = () => Math.random().toString(36).slice(2, 10);

const ACTION_LABELS: Record<WorkflowAction, string> = {
  create_lead: 'Create lead from webhook data',
  update_lead: 'Update lead fields',
  assign: 'Assign lead',
  add_tag: 'Add tag',
  remove_tag: 'Remove tag',
  set_stage: 'Move to stage',
  create_task: 'Create task',
  notify: 'Notify (task for a teammate)',
  call: 'AI call (consent checked at call time)',
  create_appointment: 'Book first free appointment slot',
  webhook: 'Send webhook (HTTPS)',
  send_whatsapp: 'Send WhatsApp (consent checked at send time)',
  send_sms: 'Send SMS (consent checked at send time)',
  send_email: 'Send email (consent checked at send time)',
};
const ACTION_CHANNEL: Partial<Record<WorkflowAction, MessageChannel>> = { send_whatsapp: 'whatsapp', send_sms: 'sms', send_email: 'email' };

export function WorkflowsPage() {
  const { orgId } = useCurrentMembership();
  const [open, setOpen] = React.useState(false);
  const list = useQuery({ queryKey: ['org', orgId, 'workflows'], queryFn: ({ signal }) => api.get<WorkflowDTO[]>(base(orgId), signal) });
  return (
    <div className="space-y-4">
      <PageHeader
        title="Workflows"
        description="Trigger → condition → action automations with versioning and execution logs. Calls and messages from workflows still pass the consent check at the moment they run."
        actions={<Button onClick={() => setOpen(true)}><Plus aria-hidden /> New workflow</Button>}
      />
      <Card>
        <CardContent className="p-0">
          {list.error ? (
            <div className="p-6"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div>
          ) : !list.data ? (
            <TableSkeleton />
          ) : list.data.length === 0 ? (
            <div className="p-6"><EmptyState icon={Workflow} title="No workflows yet" description="Example: when a new lead arrives, tag it, create a follow-up task and notify the owner." /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Trigger</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Runs</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data.map((w) => (
                  <TableRow key={w.id}>
                    <TableCell><Link to={w.id} className="font-medium hover:underline">{w.name}</Link></TableCell>
                    <TableCell className="text-sm">{triggerLabel(w.triggerType)}</TableCell>
                    <TableCell>
                      <Badge variant={w.status === 'active' ? 'success' : w.status === 'paused' ? 'warning' : 'secondary'}>{w.status}</Badge>
                      {w.currentVersion && <span className="ml-2 text-xs text-muted-foreground">v{w.currentVersion}</span>}
                    </TableCell>
                    <TableCell className="text-sm">{w.stats.runs}{w.stats.failed ? ` (${w.stats.failed} failed)` : ''}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {open && <NewWorkflowDialog orgId={orgId} open={open} onOpenChange={setOpen} />}
    </div>
  );
}

function NewWorkflowDialog({ orgId, open, onOpenChange }: { orgId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const [name, setName] = React.useState('');
  const [trigger, setTrigger] = React.useState('lead.created');
  const create = useMutation({
    mutationFn: () => api.post<WorkflowDTO & { webhookToken?: string }>(base(orgId), { name, triggerType: trigger }),
    onSuccess: (w) => {
      if (w.webhookToken) sessionStorage.setItem(`wf-token-${w.id}`, w.webhookToken);
      navigate(`/o/${orgId}/workflows/${w.id}`);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New workflow</DialogTitle>
          <DialogDescription>Workflows start as drafts. Publish to make them live.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <FormField id="wf-name" label="Name">
          <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <FormField id="wf-trigger" label="Trigger">
          <NativeSelect value={trigger} onChange={(e) => setTrigger(e.target.value)}>
            {WORKFLOW_TRIGGERS.map((t) => (
              <option key={t.type} value={t.type} disabled={!t.available}>{t.label}</option>
            ))}
          </NativeSelect>
        </FormField>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!name} loading={create.isPending} onClick={() => create.mutate()}>Create</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ builder
type Refs = { stages: Array<{ id: string; name: string; key: string }>; tags: Array<{ id: string; name: string }>; members: Array<{ id: string; label: string }>; calendars: Array<{ id: string; name: string }>; agents: Array<{ id: string; name: string }>; lines: Array<{ accountId: string; numberId: string; e164: string; accountName: string }>; senders: MessagingOptionsDTO; templates: MessageTemplateDTO[] };

function ActionParams({ step, onChange, refs }: { step: Extract<WorkflowStep, { type: 'action' }>; onChange: (p: Record<string, unknown>) => void; refs: Refs }) {
  const p = step.params;
  const set = (k: string, v: unknown) => onChange({ ...p, [k]: v === '' ? undefined : v });
  const sel = (k: string, label: string, opts: Array<{ id: string; name: string }>) => (
    <NativeSelect aria-label={label} value={String(p[k] ?? '')} onChange={(e) => set(k, e.target.value)}>
      <option value="">{label}</option>
      {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </NativeSelect>
  );
  const text = (k: string, label: string) => <Input aria-label={label} placeholder={label} value={String(p[k] ?? '')} onChange={(e) => set(k, e.target.value)} />;
  switch (step.action) {
    case 'add_tag':
    case 'remove_tag':
      return sel('tagId', 'Choose tag', refs.tags);
    case 'set_stage':
      return sel('stageId', 'Choose stage', refs.stages);
    case 'assign':
    case 'notify':
    case 'create_task':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          {sel('userId', step.action === 'assign' ? 'Choose teammate' : 'Lead owner (default)', refs.members.map((m) => ({ id: m.id, name: m.label })))}
          {step.action === 'notify' && text('message', 'Message')}
          {step.action === 'create_task' && text('title', 'Task title')}
        </div>
      );
    case 'update_lead':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input aria-label="Requirements" placeholder="Requirements" value={String((p.fields as Record<string, unknown> | undefined)?.requirements ?? '')} onChange={(e) => onChange({ ...p, fields: { ...(p.fields as object), requirements: e.target.value } })} />
          <Input aria-label="Location" placeholder="Location" value={String((p.fields as Record<string, unknown> | undefined)?.location ?? '')} onChange={(e) => onChange({ ...p, fields: { ...(p.fields as object), location: e.target.value } })} />
        </div>
      );
    case 'call': {
      const line = refs.lines.find((l) => l.numberId === p.fromNumberId);
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          {sel('agentId', 'Choose agent', refs.agents)}
          <NativeSelect aria-label="Line" value={line?.numberId ?? ''} onChange={(e) => {
            const l = refs.lines.find((x) => x.numberId === e.target.value);
            onChange({ ...p, providerAccountId: l?.accountId, fromNumberId: l?.numberId });
          }}>
            <option value="">Choose line</option>
            {refs.lines.map((l) => <option key={l.numberId} value={l.numberId}>{l.e164} — {l.accountName}</option>)}
          </NativeSelect>
          <p className="text-xs text-muted-foreground sm:col-span-2">Only leads with an active voice consent record are called, inside the suggested calling window for your country.</p>
        </div>
      );
    }
    case 'create_appointment':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          {sel('calendarId', 'Choose calendar', refs.calendars)}
          {text('title', 'Appointment title')}
        </div>
      );
    case 'webhook':
      return text('url', 'https://example.com/hook');
    case 'send_whatsapp':
    case 'send_sms':
    case 'send_email': {
      const ch = ACTION_CHANNEL[step.action]!;
      const senders = refs.senders[ch];
      const sender = senders.find((s) => s.accountId === p.providerAccountId);
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          {sel('providerAccountId', 'Send from account', senders.map((s) => ({ id: s.accountId, name: `${s.accountName} (${s.environment})` })))}
          {ch === 'sms' && sender && sel('fromNumberId', 'From number (first by default)', sender.numbers.map((n) => ({ id: n.id, name: n.e164 })))}
          {sel('templateId', ch === 'whatsapp' ? 'Approved template' : 'Template (or write text below)', refs.templates.filter((t) => t.channel === ch).map((t) => ({ id: t.id, name: t.language ? `${t.name} (${t.language})` : t.name })))}
          {ch === 'email' && !p.templateId && text('subject', 'Subject')}
          {ch !== 'whatsapp' && !p.templateId && (
            <Input className="sm:col-span-2" aria-label="Message text" placeholder="Hi {{first_name}}, …" value={String(p.text ?? '')} onChange={(e) => set('text', e.target.value)} />
          )}
          {senders.length === 0 && <p className="text-xs text-destructive sm:col-span-2">Connect an account that can send {ch} in Integrations first.</p>}
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Sent only if the lead has an active {ch} consent record and is not suppressed or marked Do Not Contact.
            {ch === 'whatsapp' && ' Workflows send approved templates (free text is only allowed within 24 hours of the contact’s last message).'}
          </p>
        </div>
      );
    }
    default:
      return null;
  }
}

function StepsEditor({ steps, onChange, refs, depth = 0 }: { steps: WorkflowStep[]; onChange: (s: WorkflowStep[]) => void; refs: Refs; depth?: number }) {
  const update = (i: number, s: WorkflowStep) => onChange(steps.map((x, j) => (j === i ? s : x)));
  const remove = (i: number) => onChange(steps.filter((_, j) => j !== i));
  const add = (type: WorkflowStep['type']) =>
    onChange([
      ...steps,
      type === 'action'
        ? { id: newId(), type, action: 'create_task', params: {} }
        : type === 'delay'
          ? { id: newId(), type, minutes: 60 }
          : { id: newId(), type, condition: { field: 'stage', op: 'eq', value: '' }, then: [], else: [] },
    ]);
  return (
    <div className="space-y-2">
      {steps.map((s, i) => (
        <div key={s.id} className="rounded-md border p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase text-muted-foreground">{i + 1}. {s.type}</span>
            <Button variant="ghost" size="icon" aria-label="Remove step" onClick={() => remove(i)}><Trash2 aria-hidden /></Button>
          </div>
          {s.type === 'action' && (
            <div className="space-y-2">
              <NativeSelect aria-label="Action" value={s.action} onChange={(e) => update(i, { ...s, action: e.target.value as WorkflowAction, params: {} })}>
                {WORKFLOW_ACTIONS.map((a) => <option key={a} value={a}>{ACTION_LABELS[a]}</option>)}
              </NativeSelect>
              <ActionParams step={s} refs={refs} onChange={(params) => update(i, { ...s, params })} />
            </div>
          )}
          {s.type === 'delay' && (
            <label className="flex items-center gap-2 text-sm">
              Wait <Input type="number" className="w-28" min={1} max={43200} value={s.minutes} onChange={(e) => update(i, { ...s, minutes: Math.max(1, Number(e.target.value) || 1) })} /> minutes
            </label>
          )}
          {s.type === 'condition' && (
            <div className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-3">
                <NativeSelect aria-label="Field" value={s.condition.field} onChange={(e) => update(i, { ...s, condition: { ...s.condition, field: e.target.value as typeof s.condition.field } })}>
                  {CONDITION_FIELDS.map((f) => <option key={f} value={f}>{f.replace(/_/g, ' ')}</option>)}
                </NativeSelect>
                <NativeSelect aria-label="Operator" value={s.condition.op} onChange={(e) => update(i, { ...s, condition: { ...s.condition, op: e.target.value as typeof s.condition.op } })}>
                  {CONDITION_OPS.map((o) => <option key={o} value={o}>{o.replace('_', ' ')}</option>)}
                </NativeSelect>
                {s.condition.field === 'stage' ? (
                  <NativeSelect aria-label="Value" value={String(s.condition.value ?? '')} onChange={(e) => update(i, { ...s, condition: { ...s.condition, value: e.target.value } })}>
                    <option value="">Choose stage</option>
                    {refs.stages.map((st) => <option key={st.id} value={st.key}>{st.name}</option>)}
                  </NativeSelect>
                ) : (
                  <Input aria-label="Value" value={String(s.condition.value ?? '')} onChange={(e) => update(i, { ...s, condition: { ...s.condition, value: e.target.value } })} />
                )}
              </div>
              {depth < 2 && (
                <div className="grid gap-2 md:grid-cols-2">
                  {(['then', 'else'] as const).map((branch) => (
                    <div key={branch} className="rounded-md bg-muted/40 p-2">
                      <p className="mb-1 text-xs font-medium">{branch === 'then' ? 'If yes' : 'If no'}</p>
                      <StepsEditor steps={s[branch]} refs={refs} depth={depth + 1} onChange={(b) => update(i, { ...s, [branch]: b })} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => add('action')}><Plus aria-hidden /> Action</Button>
        <Button size="sm" variant="outline" onClick={() => add('delay')}><Plus aria-hidden /> Delay</Button>
        {depth < 2 && <Button size="sm" variant="outline" onClick={() => add('condition')}><GitBranch aria-hidden /> Condition</Button>}
      </div>
    </div>
  );
}

export function WorkflowEditorPage() {
  const { orgId } = useCurrentMembership();
  const { workflowId = '' } = useParams();
  const qc = useQueryClient();
  const key = ['org', orgId, 'workflows', workflowId];
  const wf = useQuery({ queryKey: key, queryFn: ({ signal }) => api.get<WorkflowDTO>(`${base(orgId)}/${workflowId}`, signal) });
  const execs = useQuery({ queryKey: [...key, 'executions'], queryFn: ({ signal }) => api.get<WorkflowExecutionDTO[]>(`${base(orgId)}/${workflowId}/executions`, signal), refetchInterval: 15_000 });
  const config = useCrmConfig(orgId);
  const members = useMembers(orgId);
  const options = useQuery({ queryKey: ['org', orgId, 'calls', 'options'], queryFn: ({ signal }) => api.get<{ agents: Refs['agents']; lines: Refs['lines'] }>(`/organizations/${orgId}/calls/options`, signal), retry: false });
  const calendars = useQuery({ queryKey: ['org', orgId, 'calendars'], queryFn: ({ signal }) => api.get<Array<{ id: string; name: string }>>(`/organizations/${orgId}/calendars`, signal) });
  const senders = useQuery({ queryKey: ['org', orgId, 'messages', 'options'], queryFn: ({ signal }) => api.get<MessagingOptionsDTO>(`/organizations/${orgId}/messages/options`, signal), retry: false });
  const templates = useQuery({ queryKey: ['org', orgId, 'message-templates'], queryFn: ({ signal }) => api.get<MessageTemplateDTO[]>(`/organizations/${orgId}/message-templates`, signal), retry: false });
  const [steps, setSteps] = React.useState<WorkflowStep[] | null>(null);
  React.useEffect(() => {
    if (wf.data && steps === null) setSteps(wf.data.draftDefinition.steps);
  }, [wf.data, steps]);
  const token = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`wf-token-${workflowId}`) : null;
  const onDone = (w: WorkflowDTO) => qc.setQueryData(key, w);
  const save = useMutation({ mutationFn: () => api.patch<WorkflowDTO>(`${base(orgId)}/${workflowId}`, { definition: { steps } }), onSuccess: (w) => (onDone(w), toast.success('Draft saved')), onError: (e) => toast.error(errorMessage(e)) });
  const act = useMutation({
    mutationFn: async (action: 'publish' | 'pause' | 'resume') => {
      if (action === 'publish') await api.patch(`${base(orgId)}/${workflowId}`, { definition: { steps } });
      return api.post<WorkflowDTO>(`${base(orgId)}/${workflowId}/${action}`, {});
    },
    onSuccess: (w) => (onDone(w), qc.invalidateQueries({ queryKey: ['org', orgId, 'workflows'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (wf.error) return <ErrorState error={wf.error} onRetry={() => wf.refetch()} />;
  if (!wf.data || steps === null) return <TableSkeleton />;
  const w = wf.data;
  const refs: Refs = {
    stages: config.data?.stages ?? [],
    tags: config.data?.tags ?? [],
    members: (members.data ?? []).filter((m) => m.status === 'active').map((m) => ({ id: m.userId, label: m.fullName ?? m.email })),
    calendars: calendars.data ?? [],
    agents: options.data?.agents ?? [],
    lines: options.data?.lines ?? [],
    senders: senders.data ?? { whatsapp: [], sms: [], email: [] },
    templates: templates.data ?? [],
  };
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/workflows`}><ArrowLeft aria-hidden /> Workflows</Link>
      </Button>
      <PageHeader
        title={w.name}
        description={`Trigger: ${triggerLabel(w.triggerType)} · ${w.currentVersion ? `live version v${w.currentVersion}` : 'not published yet'}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" loading={save.isPending} onClick={() => save.mutate()}>Save draft</Button>
            <Button loading={act.isPending} onClick={() => act.mutate('publish')}><Upload aria-hidden /> Publish</Button>
            {w.status === 'active' && <Button variant="outline" onClick={() => act.mutate('pause')}><Pause aria-hidden /> Pause</Button>}
            {w.status === 'paused' && <Button variant="outline" onClick={() => act.mutate('resume')}><Play aria-hidden /> Resume</Button>}
          </div>
        }
      />
      <div className="flex items-center gap-2">
        <Badge variant={w.status === 'active' ? 'success' : w.status === 'paused' ? 'warning' : 'secondary'}>{w.status}</Badge>
        {w.hasUnpublishedChanges && w.currentVersion && <span className="text-xs text-muted-foreground">Unpublished changes</span>}
      </div>
      {w.webhookUrl && (
        <Alert variant="info" title="Webhook trigger">
          <p className="break-all text-xs">POST {w.webhookUrl}</p>
          {token ? (
            <p className="mt-1 break-all text-xs">
              Header <code>X-VoxLead-Token: {token}</code>{' '}
              <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(token)} aria-label="Copy token"><Copy aria-hidden /></Button>
              <br />Copy it now — it is shown only once.
            </p>
          ) : (
            <p className="mt-1 text-xs">Send the token you saved when the workflow was created in the X-VoxLead-Token header.</p>
          )}
        </Alert>
      )}
      <Card>
        <CardHeader><CardTitle>Steps</CardTitle></CardHeader>
        <CardContent>
          <StepsEditor steps={steps} onChange={setSteps} refs={refs} />
          <p className="mt-3 text-xs text-muted-foreground">Conditions and outgoing webhooks need the Advanced workflows feature. Failed actions are retried up to 3 times.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Execution log</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {!execs.data?.length ? (
            <p className="text-sm text-muted-foreground">No runs yet.</p>
          ) : (
            execs.data.map((e) => (
              <details key={e.id} className="rounded-md border p-2 text-sm">
                <summary className="cursor-pointer">
                  <Badge variant={e.status === 'completed' ? 'success' : e.status === 'failed' ? 'destructive' : 'secondary'}>{e.status}</Badge>{' '}
                  {formatDateTime(e.startedAt)} · v{e.version} · {e.eventType ?? ''}
                  {e.leadId && <> · <Link className="underline" to={`/o/${orgId}/leads/${e.leadId}`}>lead</Link></>}
                  {e.resumeAt && e.status === 'waiting' && <> · resumes {formatDateTime(e.resumeAt)}</>}
                </summary>
                <ul className="mt-2 space-y-1 text-xs">
                  {e.logs.map((l, i) => (
                    <li key={i}><span className="font-mono">{l.stepType}</span> — {l.status}{l.message ? `: ${l.message}` : ''}</li>
                  ))}
                </ul>
              </details>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
