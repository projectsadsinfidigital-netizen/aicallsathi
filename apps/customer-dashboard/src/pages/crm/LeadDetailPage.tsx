import { useMutation } from '@tanstack/react-query';
import {
  CALL_OUTCOMES,
  CALL_OUTCOME_LABELS,
  PURCHASE_TIMELINES,
  PURCHASE_TIMELINE_LABELS,
  type ActivityDTO,
  type CrmConfigDTO,
  type LeadDTO,
} from '@voxlead/shared-types';
import { ArrowLeft, CheckCircle2, Circle, Pin, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect, Separator, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { crmBase, useActivities, useCrmConfig, useInvalidateCrm, useLead, useMembers, useNotes, useTasks } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { StartCallButton } from '../calls/calls';
import { CustomFieldInput, ScoreBadge, StageBadge } from './components';

type Draft = Record<string, unknown>;

const ACTIVITY_TEXT: Record<string, (a: ActivityDTO) => string> = {
  'lead.created': () => 'created the lead',
  'lead.imported': () => 'imported the lead from CSV',
  'lead.stage_changed': (a) => `moved it from ${a.metadata.from} to ${a.metadata.to}`,
  'lead.assigned': () => 'changed the assignee',
  'lead.call_outcome': (a) => `logged call outcome: ${CALL_OUTCOME_LABELS[a.metadata.outcome as keyof typeof CALL_OUTCOME_LABELS] ?? a.metadata.outcome}`,
  'lead.tag_added': (a) => `added tag “${a.metadata.tag}”`,
  'lead.tag_removed': (a) => `removed tag “${a.metadata.tag}”`,
  'lead.deleted': () => 'deleted the lead',
  'lead.restored': () => 'restored the lead',
  'note.added': (a) => `added a note: “${a.metadata.preview}”`,
  'task.created': (a) => `created task “${a.metadata.title}”`,
  'task.completed': (a) => `completed task “${a.metadata.title}”`,
};

function QualificationCard({ lead, config, orgId, canWrite, canAssign }: { lead: LeadDTO; config: CrmConfigDTO; orgId: string; canWrite: boolean; canAssign: boolean }) {
  const members = useMembers(orgId);
  const invalidate = useInvalidateCrm(orgId);
  const [draft, setDraft] = React.useState<Draft>({});
  const [custom, setCustom] = React.useState<Record<string, unknown>>({});
  React.useEffect(() => {
    setDraft({});
    setCustom({});
  }, [lead.id, lead.updatedAt]);
  const val = (k: keyof LeadDTO): unknown => (k in draft ? draft[k] : lead[k]);
  const set = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
  const dirty = Object.keys(draft).length > 0 || Object.keys(custom).length > 0;
  const tagIds: string[] = (draft.tagIds as string[] | undefined) ?? lead.tags.map((t) => t.id);

  const save = useMutation({
    mutationFn: () => api.patch<LeadDTO>(`${crmBase(orgId)}/leads/${lead.id}`, { ...draft, ...(Object.keys(custom).length ? { customValues: custom } : {}) }),
    onSuccess: () => {
      toast.success('Lead saved.');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const fields = config.customFields.filter((f) => !f.archived);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle>Qualification</CardTitle>
        {canWrite && (
          <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
            Save changes
          </Button>
        )}
      </CardHeader>
      <CardContent>
        <fieldset disabled={!canWrite} className="grid gap-4 sm:grid-cols-2">
          <FormField id="ld-stage" label="Stage">
            <NativeSelect value={(draft.stageId as string | undefined) ?? lead.stage.id} onChange={(e) => set('stageId', e.target.value)}>
              {config.stages.filter((s) => !s.archived || s.id === lead.stage.id).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="ld-assignee" label="Assigned to">
            <NativeSelect
              disabled={!canAssign}
              value={'assignedTo' in draft ? ((draft.assignedTo as string | null) ?? '') : (lead.assignee?.id ?? '')}
              onChange={(e) => set('assignedTo', e.target.value || null)}
            >
              <option value="">Unassigned</option>
              {members.data?.filter((m) => m.status === 'active').map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.fullName ?? m.email}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="ld-title" label="Requirement / title" className="sm:col-span-2">
            <Input value={(val('title') as string | null) ?? ''} onChange={(e) => set('title', e.target.value)} />
          </FormField>
          <FormField id="ld-req" label="Requirements" className="sm:col-span-2">
            <textarea
              className="min-h-20 rounded-md border bg-card px-3 py-2 text-sm"
              value={(val('requirements') as string | null) ?? ''}
              onChange={(e) => set('requirements', e.target.value)}
            />
          </FormField>
          <FormField id="ld-budget" label="Budget">
            <Input
              type="number"
              min={0}
              value={(val('budgetAmount') as number | null | undefined) ?? ''}
              onChange={(e) => set('budgetAmount', e.target.value === '' ? null : Number(e.target.value))}
            />
          </FormField>
          <FormField id="ld-currency" label="Currency">
            <Input maxLength={3} placeholder="INR" value={(val('budgetCurrency') as string | null) ?? ''} onChange={(e) => set('budgetCurrency', e.target.value.toUpperCase() || null)} />
          </FormField>
          <FormField id="ld-location" label="Location">
            <Input value={(val('location') as string | null) ?? ''} onChange={(e) => set('location', e.target.value)} />
          </FormField>
          <FormField id="ld-timeline" label="Purchase timeline">
            <NativeSelect value={String(val('purchaseTimeline'))} onChange={(e) => set('purchaseTimeline', e.target.value)}>
              {PURCHASE_TIMELINES.map((t) => (
                <option key={t} value={t}>
                  {PURCHASE_TIMELINE_LABELS[t]}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="ld-outcome" label="Last call outcome">
            <NativeSelect value={(val('lastCallOutcome') as string | null) ?? ''} onChange={(e) => set('lastCallOutcome', e.target.value || null)}>
              <option value="">—</option>
              {CALL_OUTCOMES.map((o) => (
                <option key={o} value={o}>
                  {CALL_OUTCOME_LABELS[o]}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="ld-appt" label="Appointment interest">
            <NativeSelect value={val('appointmentInterest') ? 'yes' : 'no'} onChange={(e) => set('appointmentInterest', e.target.value === 'yes')}>
              <option value="no">No</option>
              <option value="yes">Yes, wants an appointment</option>
            </NativeSelect>
          </FormField>
          <div className="grid gap-2 sm:col-span-2">
            <span className="text-sm font-medium">Tags</span>
            <div className="flex flex-wrap gap-1.5">
              {config.tags.length === 0 && <span className="text-xs text-muted-foreground">No tags yet. Create them in CRM settings.</span>}
              {config.tags.map((t) => {
                const on = tagIds.includes(t.id);
                return (
                  <button
                    type="button"
                    key={t.id}
                    aria-pressed={on}
                    onClick={() => set('tagIds', on ? tagIds.filter((x) => x !== t.id) : [...tagIds, t.id])}
                    className="rounded-md border px-2 py-1 text-xs"
                    style={on ? { backgroundColor: t.color, color: 'white', borderColor: t.color } : undefined}
                  >
                    {t.name}
                  </button>
                );
              })}
            </div>
          </div>
          {fields.map((f) => (
            <FormField key={f.id} id={`ld-cf-${f.key}`} label={`${f.label}${f.required ? ' *' : ''}`}>
              <CustomFieldInput
                id={`ld-cf-${f.key}`}
                field={f}
                value={f.key in custom ? custom[f.key] : lead.customValues[f.key]}
                onChange={(v) => setCustom((c) => ({ ...c, [f.key]: v }))}
              />
            </FormField>
          ))}
        </fieldset>
      </CardContent>
    </Card>
  );
}

function TasksCard({ orgId, leadId, canWrite }: { orgId: string; leadId: string; canWrite: boolean }) {
  const tasks = useTasks(orgId, { leadId, assignedTo: 'any', status: 'all' });
  const invalidate = useInvalidateCrm(orgId);
  const [title, setTitle] = React.useState('');
  const [due, setDue] = React.useState('');
  const add = useMutation({
    mutationFn: () => api.post(`${crmBase(orgId)}/tasks`, { leadId, title, dueAt: due ? new Date(due).toISOString() : null }),
    onSuccess: () => {
      setTitle('');
      setDue('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.patch(`${crmBase(orgId)}/tasks/${id}`, { status }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tasks & follow-ups</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {canWrite && (
          <form
            className="grid gap-2 sm:grid-cols-[1fr_auto_auto]"
            onSubmit={(e) => {
              e.preventDefault();
              if (title.trim()) add.mutate();
            }}
          >
            <Input placeholder="e.g. Call back about site visit" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Task title" />
            <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
            <Button type="submit" size="sm" loading={add.isPending} disabled={!title.trim()}>
              Add
            </Button>
          </form>
        )}
        {tasks.data?.length === 0 && <p className="text-sm text-muted-foreground">No tasks.</p>}
        <ul className="space-y-1">
          {tasks.data?.map((t) => (
            <li key={t.id} className="flex items-start gap-2 rounded-md p-1.5 text-sm hover:bg-muted/50">
              <button
                type="button"
                disabled={!canWrite}
                aria-label={t.status === 'done' ? `Reopen ${t.title}` : `Complete ${t.title}`}
                onClick={() => toggle.mutate({ id: t.id, status: t.status === 'done' ? 'open' : 'done' })}
              >
                {t.status === 'done' ? <CheckCircle2 className="size-4 text-success" /> : <Circle className="size-4 text-muted-foreground" />}
              </button>
              <div className="min-w-0 flex-1">
                <p className={t.status === 'done' ? 'text-muted-foreground line-through' : ''}>{t.title}</p>
                <p className={`text-xs ${t.status === 'open' && t.dueAt && new Date(t.dueAt) < new Date() ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {t.dueAt ? `Due ${formatDateTime(t.dueAt)}` : 'No due date'} · {t.assignee?.name ?? t.assignee?.email ?? 'Unassigned'}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function NotesCard({ orgId, leadId, canWrite, userId }: { orgId: string; leadId: string; canWrite: boolean; userId: string }) {
  const notes = useNotes(orgId, leadId);
  const invalidate = useInvalidateCrm(orgId);
  const [body, setBody] = React.useState('');
  const add = useMutation({
    mutationFn: () => api.post(`${crmBase(orgId)}/leads/${leadId}/notes`, { body }),
    onSuccess: () => {
      setBody('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pin = useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => api.patch(`${crmBase(orgId)}/notes/${id}`, { pinned }),
    onSuccess: invalidate,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notes</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {canWrite && (
          <div className="grid gap-2">
            <textarea
              className="min-h-20 rounded-md border bg-card px-3 py-2 text-sm"
              placeholder="Add a note…"
              aria-label="New note"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <Button size="sm" className="justify-self-end" disabled={!body.trim()} loading={add.isPending} onClick={() => add.mutate()}>
              Add note
            </Button>
          </div>
        )}
        {notes.data?.map((n) => (
          <div key={n.id} className="rounded-md border p-3 text-sm">
            <p className="whitespace-pre-wrap">{n.body}</p>
            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <span>
                {n.author?.name ?? n.author?.email ?? 'Someone'} · {formatDateTime(n.createdAt)}
              </span>
              {n.author?.id === userId && (
                <button type="button" className="ml-auto" aria-label={n.pinned ? 'Unpin note' : 'Pin note'} onClick={() => pin.mutate({ id: n.id, pinned: !n.pinned })}>
                  <Pin className={`size-3.5 ${n.pinned ? 'fill-current text-primary' : ''}`} />
                </button>
              )}
              {n.pinned && n.author?.id !== userId && <Pin className="ml-auto size-3.5 fill-current text-primary" aria-label="Pinned" />}
            </div>
          </div>
        ))}
        {notes.data?.length === 0 && <p className="text-sm text-muted-foreground">No notes yet.</p>}
      </CardContent>
    </Card>
  );
}

export function LeadDetailPage() {
  const { leadId = '' } = useParams();
  const { membership, orgId, data: me } = useCurrentMembership();
  const navigate = useNavigate();
  const lead = useLead(orgId, leadId);
  const config = useCrmConfig(orgId);
  const activities = useActivities(orgId, leadId);
  const invalidate = useInvalidateCrm(orgId);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const del = useMutation({
    mutationFn: () => api.delete(`${crmBase(orgId)}/leads/${leadId}`),
    onSuccess: () => {
      toast.success('Lead deleted.');
      invalidate();
      navigate(`/o/${orgId}/leads`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (lead.error) return <ErrorState error={lead.error} onRetry={() => lead.refetch()} />;
  if (!lead.data || !config.data) return <Skeleton className="h-96 w-full" />;
  const l = lead.data;
  const canWrite = can(membership, 'leads.write') && membership?.organization.status === 'active';

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/leads`}>
          <ArrowLeft aria-hidden /> Leads
        </Link>
      </Button>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
            {l.contact.name} <StageBadge stage={l.stage} /> <ScoreBadge score={l.score} />
          </h1>
          <p className="text-sm text-muted-foreground">{[l.title, l.contact.company].filter(Boolean).join(' · ') || 'No requirement captured yet'}</p>
        </div>
        <div className="flex gap-2">
        {can(membership, 'calls.make') && <StartCallButton orgId={orgId} leadId={l.id} disabled={!l.contact.phone || l.contact.doNotContact} />}
        {can(membership, 'leads.delete') && (
          <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden /> Delete
          </Button>
        )}
        </div>
      </div>
      {l.contact.doNotContact && (
        <Alert variant="destructive" title="Do not contact">
          {l.contact.doNotContactReason ?? 'This contact must not be called or messaged.'}
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          <QualificationCard lead={l} config={config.data} orgId={orgId} canWrite={canWrite} canAssign={can(membership, 'leads.assign')} />
          <NotesCard orgId={orgId} leadId={l.id} canWrite={canWrite} userId={me?.profile.id ?? ''} />
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Contact</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p>
                <Link className="font-medium hover:underline" to={`/o/${orgId}/contacts/${l.contact.id}`}>
                  {l.contact.name}
                </Link>
                {l.contact.jobTitle ? ` · ${l.contact.jobTitle}` : ''}
              </p>
              {l.contact.email && <p><a className="hover:underline" href={`mailto:${l.contact.email}`}>{l.contact.email}</a></p>}
              {l.contact.phone && <p className="tabular-nums">{l.contact.phone}</p>}
              {(l.contact.city || l.contact.region) && <p className="text-muted-foreground">{[l.contact.city, l.contact.region, l.contact.countryCode].filter(Boolean).join(', ')}</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Score: {l.score}/100</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {l.scoreBreakdown.length === 0 && <p className="text-muted-foreground">No scoring rules match yet.</p>}
              {l.scoreBreakdown.map((b) => (
                <p key={b.ruleId} className="flex justify-between gap-2">
                  <span>{b.name}</span>
                  <span className={`tabular-nums ${b.points < 0 ? 'text-destructive' : 'text-success'}`}>{b.points > 0 ? `+${b.points}` : b.points}</span>
                </p>
              ))}
              <p className="pt-2 text-xs text-muted-foreground">Rule-based. Configure the rules in CRM settings.</p>
            </CardContent>
          </Card>
          <TasksCard orgId={orgId} leadId={l.id} canWrite={canWrite} />
          <Card>
            <CardHeader>
              <CardTitle>Source & attribution</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p>Source: {l.source?.name ?? '—'}</p>
              {Object.entries(l.utm).filter(([, v]) => v).map(([k, v]) => (
                <p key={k} className="text-muted-foreground">
                  utm_{k}: {v}
                </p>
              ))}
              {l.landingPageUrl && <p className="truncate text-muted-foreground">Landing page: {l.landingPageUrl}</p>}
              {l.referrerUrl && <p className="truncate text-muted-foreground">Referrer: {l.referrerUrl}</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Activity</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="space-y-3 text-sm">
                {activities.data?.map((a) => (
                  <li key={a.id}>
                    <p>
                      <span className="font-medium">{a.actor?.name ?? a.actor?.email ?? 'System'}</span> {(ACTIVITY_TEXT[a.activityType] ?? (() => a.activityType))(a)}
                    </p>
                    <p className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</p>
                  </li>
                ))}
              </ol>
              <Separator className="my-3" />
              <p className="text-xs text-muted-foreground">
                Created {formatDateTime(l.createdAt)} · {l.engagementCount} interaction{l.engagementCount === 1 ? '' : 's'}
              </p>
              {l.convertedAt && <Badge variant="success" className="mt-2">Converted {formatDateTime(l.convertedAt)}</Badge>}
            </CardContent>
          </Card>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this lead?"
        description="It disappears from lists and reports. Its history is kept."
        confirmLabel="Delete"
        destructive
        loading={del.isPending}
        onConfirm={() => del.mutate()}
      />
    </div>
  );
}
