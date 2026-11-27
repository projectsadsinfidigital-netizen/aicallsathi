import { useMutation } from '@tanstack/react-query';
import {
  AGENT_LANGUAGES,
  AGENT_TONES,
  MOCK_VOICES,
  QUESTION_TARGETS,
  QUESTION_TYPES,
  REQUIRED_INFO_KEYS,
  VOICE_PROVIDERS,
  type AgentConfig,
  type AgentDTO,
  type QualificationQuestion,
} from '@voxlead/shared-types';
import { publishProblems } from '@voxlead/validation';
import { ArrowLeft, Copy, FlaskConical, Plus, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { agentsBase, useAgent, useAgentVersions, useInvalidateAgents, useKnowledge, usePreview } from '@/hooks/use-agents';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';
import { AgentStatusBadge } from './AgentsPage';
import { StringListEditor, TextArea } from './editors';
import { TestChatDialog } from './TestChat';

const TABS = { setup: 'Setup', conversation: 'Conversation', qualification: 'Qualification', knowledge: 'Knowledge & FAQs', rules: 'Rules & disclosures', versions: 'Versions', preview: 'Preview' } as const;
type Tab = keyof typeof TABS;
type Meta = { name: string; description: string; industry: string; purpose: string };

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  );
}

function QuestionsEditor({ questions, onChange, disabled }: { questions: QualificationQuestion[]; onChange: (q: QualificationQuestion[]) => void; disabled: boolean }) {
  const update = (i: number, patch: Partial<QualificationQuestion>) => onChange(questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  return (
    <div className="space-y-3">
      {questions.map((q, i) => (
        <div key={i} className="grid gap-2 rounded-md border p-3 md:grid-cols-[10rem_1fr]">
          <Input aria-label="Key" value={q.key} disabled={disabled} onChange={(e) => update(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
          <Input aria-label="Question" value={q.question} disabled={disabled} onChange={(e) => update(i, { question: e.target.value })} />
          <div className="flex flex-wrap items-center gap-2 md:col-span-2">
            <NativeSelect aria-label="Answer type" className="w-32" value={q.type} disabled={disabled} onChange={(e) => update(i, { type: e.target.value as QualificationQuestion['type'] })}>
              {QUESTION_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label="Saves to CRM field" className="w-48" value={q.target ?? ''} disabled={disabled} onChange={(e) => update(i, { target: (e.target.value || null) as QualificationQuestion['target'] })}>
              <option value="">Not saved to a CRM field</option>
              {QUESTION_TARGETS.map((t) => (
                <option key={t} value={t}>
                  CRM: {t.replace('_', ' ')}
                </option>
              ))}
            </NativeSelect>
            {q.type === 'choice' && (
              <Input
                aria-label="Options"
                className="min-w-48 flex-1"
                placeholder="Options, comma separated"
                value={q.options.join(', ')}
                disabled={disabled}
                onChange={(e) => update(i, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })}
              />
            )}
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={q.required} disabled={disabled} onChange={(e) => update(i, { required: e.target.checked })} /> Required
            </label>
            <Button type="button" size="icon" variant="ghost" className="ml-auto" aria-label={`Remove question ${q.key}`} disabled={disabled} onClick={() => onChange(questions.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
        </div>
      ))}
      {!disabled && (
        <Button type="button" variant="outline" onClick={() => onChange([...questions, { key: `question_${questions.length + 1}`, question: '', type: 'text', options: [], required: true, target: null }])}>
          <Plus aria-hidden /> Add question
        </Button>
      )}
    </div>
  );
}

function KnowledgeTab({ orgId, agentId, config, set, disabled }: { orgId: string; agentId: string; config: AgentConfig; set: (c: Partial<AgentConfig>) => void; disabled: boolean }) {
  const docs = useKnowledge(orgId, agentId);
  const invalidate = useInvalidateAgents(orgId);
  const [title, setTitle] = React.useState('');
  const [content, setContent] = React.useState('');
  const add = useMutation({
    mutationFn: () => api.post(`${agentsBase(orgId)}/${agentId}/knowledge`, { title, content }),
    onSuccess: () => {
      setTitle('');
      setContent('');
      invalidate();
      toast.success('Knowledge added.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`${agentsBase(orgId)}/${agentId}/knowledge/${id}`), onSuccess: invalidate });
  return (
    <div className="grid gap-4">
      <Alert variant="info" title="The agent only states facts found here">
        Add your real prices, offers, availability, timings and policies as FAQs or documents. If a caller asks something not covered, the agent says it will check with the team — it never guesses.
      </Alert>
      <Section title="FAQs" description="Approved question-and-answer pairs. Saved with the draft.">
        {config.faqs.map((f, i) => (
          <div key={i} className="grid gap-2 rounded-md border p-3">
            <div className="flex gap-2">
              <Input aria-label={`FAQ ${i + 1} question`} placeholder="Question" value={f.question} disabled={disabled} onChange={(e) => set({ faqs: config.faqs.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)) })} />
              <Button type="button" size="icon" variant="ghost" aria-label={`Remove FAQ ${i + 1}`} disabled={disabled} onClick={() => set({ faqs: config.faqs.filter((_, j) => j !== i) })}>
                <Trash2 />
              </Button>
            </div>
            <TextArea aria-label={`FAQ ${i + 1} answer`} placeholder="Approved answer" value={f.answer} disabled={disabled} onChange={(e) => set({ faqs: config.faqs.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} />
          </div>
        ))}
        {!disabled && (
          <Button type="button" variant="outline" className="justify-self-start" onClick={() => set({ faqs: [...config.faqs, { question: '', answer: '' }] })}>
            <Plus aria-hidden /> Add FAQ
          </Button>
        )}
      </Section>
      <Section title="Knowledge documents" description="Plain-text business information (project details, timings, policies). Saved immediately; used by tests right away.">
        {docs.data?.map((d) => (
          <details key={d.id} className="rounded-md border p-3 text-sm">
            <summary className="flex cursor-pointer items-center justify-between gap-2 font-medium">
              {d.title}
              {!disabled && (
                <Button type="button" size="sm" variant="ghost" onClick={(e) => (e.preventDefault(), remove.mutate(d.id))}>
                  Delete
                </Button>
              )}
            </summary>
            <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{d.content}</p>
          </details>
        ))}
        {docs.data?.length === 0 && <p className="text-sm text-muted-foreground">No documents yet.</p>}
        {!disabled && (
          <div className="grid gap-2 rounded-md border border-dashed p-3">
            <Input aria-label="Document title" placeholder="Title, e.g. Skyline Heights project details" value={title} onChange={(e) => setTitle(e.target.value)} />
            <TextArea aria-label="Document content" className="min-h-32" placeholder="Paste approved information…" value={content} onChange={(e) => setContent(e.target.value)} />
            <Button type="button" className="justify-self-start" disabled={!title.trim() || !content.trim()} loading={add.isPending} onClick={() => add.mutate()}>
              Add document
            </Button>
          </div>
        )}
      </Section>
    </div>
  );
}

function VersionsTab({ orgId, agent, canPublish }: { orgId: string; agent: AgentDTO; canPublish: boolean }) {
  const versions = useAgentVersions(orgId, agent.id);
  const invalidate = useInvalidateAgents(orgId);
  const [target, setTarget] = React.useState<number | null>(null);
  const rollback = useMutation({
    mutationFn: (version: number) => api.post(`${agentsBase(orgId)}/${agent.id}/rollback`, { version }),
    onSuccess: () => {
      toast.success('Rolled back. The old configuration is now the newest published version.');
      setTarget(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!versions.data) return <Skeleton className="h-40" />;
  if (!versions.data.length) return <Alert variant="info" title="Not published yet. Publish the draft to create version 1." />;
  return (
    <Section title="Version history" description="Published versions are immutable. Rolling back publishes an old version again as the newest one.">
      {versions.data.map((v) => (
        <div key={v.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
          <span className="font-semibold">v{v.version}</span>
          {v.version === agent.currentVersion && <span className="text-xs font-medium text-success">Current</span>}
          <span className="flex-1 text-muted-foreground">
            {v.changeNote ?? 'No note'}
            {v.rolledBackFrom ? ` (from v${v.rolledBackFrom})` : ''}
          </span>
          <span className="text-xs text-muted-foreground">
            {v.publishedBy?.name ?? v.publishedBy?.email ?? 'Unknown'} · {formatDateTime(v.publishedAt)}
          </span>
          {canPublish && v.version !== agent.currentVersion && (
            <Button size="sm" variant="outline" onClick={() => setTarget(v.version)}>
              Roll back to v{v.version}
            </Button>
          )}
        </div>
      ))}
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`Roll back to version ${target}?`}
        description="This publishes that configuration as a new version and replaces the current draft."
        confirmLabel="Roll back"
        loading={rollback.isPending}
        onConfirm={() => target && rollback.mutate(target)}
      />
    </Section>
  );
}

function PreviewTab({ orgId, agentId, dirty }: { orgId: string; agentId: string; dirty: boolean }) {
  const preview = usePreview(orgId, agentId, true);
  return (
    <div className="grid gap-4">
      {dirty && <Alert variant="warning" title="Preview shows the last saved draft. Save to include your latest edits." />}
      {preview.data?.problems.length ? (
        <Alert variant="warning" title="Fix before publishing">
          {preview.data.problems.join(' ')}
        </Alert>
      ) : null}
      <Section title="Opening" description="How the call starts.">
        {preview.data?.opening.map((t, i) => (
          <p key={i} className="rounded-md bg-muted px-3 py-2 text-sm">
            {t.text}
          </p>
        ))}
      </Section>
      <Section title="Compiled instructions" description="What a real AI voice model will receive in Phase 6. Non-negotiable guardrails are always added last.">
        <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{preview.data?.systemPrompt ?? 'Loading…'}</pre>
      </Section>
    </div>
  );
}

export function AgentEditorPage() {
  const { agentId = '' } = useParams();
  const { membership, orgId } = useCurrentMembership();
  const navigate = useNavigate();
  const agent = useAgent(orgId, agentId);
  const invalidate = useInvalidateAgents(orgId);
  const [tab, setTab] = React.useState<Tab>('setup');
  const [config, setConfig] = React.useState<AgentConfig | null>(null);
  const [meta, setMeta] = React.useState<Meta | null>(null);
  const [testing, setTesting] = React.useState<'draft' | 'published' | null>(null);
  const [publishing, setPublishing] = React.useState(false);
  const [changeNote, setChangeNote] = React.useState('');
  const [archiving, setArchiving] = React.useState(false);

  React.useEffect(() => {
    if (!agent.data) return;
    setConfig(agent.data.draftConfig);
    setMeta({ name: agent.data.name, description: agent.data.description ?? '', industry: agent.data.industry ?? '', purpose: agent.data.purpose ?? '' });
  }, [agent.data]);

  const a = agent.data;
  const archived = a?.status === 'archived';
  const canManage = can(membership, 'agents.manage') && membership?.organization.status === 'active';
  const canPublish = can(membership, 'agents.publish') && membership?.organization.status === 'active';
  const disabled = !canManage || archived;
  const dirty =
    !!a && !!config && !!meta && (JSON.stringify(config) !== JSON.stringify(a.draftConfig) || meta.name !== a.name || meta.description !== (a.description ?? '') || meta.industry !== (a.industry ?? '') || meta.purpose !== (a.purpose ?? ''));

  const save = useMutation({
    mutationFn: () => api.patch<AgentDTO>(`${agentsBase(orgId)}/${agentId}`, { ...meta, description: meta!.description || null, industry: meta!.industry || null, purpose: meta!.purpose || null, config }),
    onSuccess: () => {
      toast.success('Draft saved.');
      invalidate();
    },
    onError: (e) => toast.error(e instanceof ApiError && e.code === 'VALIDATION_FAILED' ? 'Some fields are invalid — check question keys, options and the transfer number.' : errorMessage(e)),
  });
  const publish = useMutation({
    mutationFn: async () => {
      if (dirty) await save.mutateAsync();
      return api.post<AgentDTO>(`${agentsBase(orgId)}/${agentId}/publish`, { changeNote: changeNote || undefined });
    },
    onSuccess: (r) => {
      toast.success(`Published version ${r.currentVersion}.`);
      setPublishing(false);
      setChangeNote('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const action = useMutation({
    mutationFn: (path: 'clone' | 'archive' | 'restore') => api.post<AgentDTO>(`${agentsBase(orgId)}/${agentId}/${path}`),
    onSuccess: (r, path) => {
      invalidate();
      setArchiving(false);
      if (path === 'clone') {
        toast.success('Agent cloned.');
        navigate(`/o/${orgId}/agents/${r.id}`);
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (agent.error) return <ErrorState error={agent.error} onRetry={() => agent.refetch()} />;
  if (!a || !config || !meta) return <Skeleton className="h-96 w-full" />;
  const set = (patch: Partial<AgentConfig>) => setConfig((c) => ({ ...c!, ...patch }));
  const problems = publishProblems(config);

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/agents`}>
          <ArrowLeft aria-hidden /> AI Agent Studio
        </Link>
      </Button>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{a.name}</h1>
          <AgentStatusBadge agent={a} />
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && !archived && (
            <Button variant="outline" onClick={() => (dirty ? save.mutateAsync().then(() => setTesting('draft')) : setTesting('draft'))}>
              <FlaskConical aria-hidden /> Test draft
            </Button>
          )}
          {canManage && a.currentVersion && !archived && (
            <Button variant="outline" onClick={() => setTesting('published')}>
              Test v{a.currentVersion}
            </Button>
          )}
          {canManage && !archived && (
            <Button variant="outline" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
              Save draft
            </Button>
          )}
          {canPublish && !archived && (
            <Button onClick={() => setPublishing(true)} disabled={!dirty && !a.hasUnpublishedChanges}>
              Publish
            </Button>
          )}
          {canManage && (
            <>
              <Button variant="ghost" size="icon" aria-label="Clone agent" onClick={() => action.mutate('clone')}>
                <Copy />
              </Button>
              {archived ? (
                <Button variant="outline" onClick={() => action.mutate('restore')}>
                  Restore
                </Button>
              ) : (
                <Button variant="ghost" className="text-destructive" onClick={() => setArchiving(true)}>
                  Archive
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {archived && <Alert variant="warning" title="This agent is archived. Restore it to edit, test or publish." />}
      {!canManage && <Alert variant="info" title="You can view this agent. Only owners, admins and managers can edit it." />}

      <div role="tablist" aria-label="Agent configuration" className="flex flex-wrap gap-1 border-b">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('-mb-px border-b-2 px-3 py-2 text-sm', tab === t ? 'border-primary font-medium' : 'border-transparent text-muted-foreground')}>
            {TABS[t]}
          </button>
        ))}
      </div>

      {tab === 'setup' && (
        <fieldset disabled={disabled} className="grid gap-4">
          <Section title="Details">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="ag-name" label="Agent name">
                <Input value={meta.name} maxLength={80} onChange={(e) => setMeta({ ...meta, name: e.target.value })} />
              </FormField>
              <FormField id="ag-industry" label="Industry">
                <Input value={meta.industry} maxLength={60} onChange={(e) => setMeta({ ...meta, industry: e.target.value })} />
              </FormField>
              <FormField id="ag-purpose" label="Purpose" className="sm:col-span-2">
                <Input value={meta.purpose} maxLength={500} onChange={(e) => setMeta({ ...meta, purpose: e.target.value })} />
              </FormField>
              <FormField id="ag-desc" label="Description" className="sm:col-span-2">
                <TextArea value={meta.description} maxLength={500} onChange={(e) => setMeta({ ...meta, description: e.target.value })} />
              </FormField>
            </div>
          </Section>
          <Section title="Voice & personality" description="Real voices become available after you connect your own voice provider (Integrations, Phase 5). Tests use a simulated voice.">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="ag-lang" label="Language">
                <NativeSelect value={config.language} onChange={(e) => set({ language: e.target.value as AgentConfig['language'] })}>
                  {AGENT_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField id="ag-tone" label="Tone">
                <NativeSelect value={config.tone} onChange={(e) => set({ tone: e.target.value as AgentConfig['tone'] })}>
                  {AGENT_TONES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField id="ag-vprov" label="Voice provider">
                <NativeSelect value={config.voice.provider} onChange={(e) => set({ voice: { provider: e.target.value as AgentConfig['voice']['provider'], voiceId: e.target.value === 'mock' ? MOCK_VOICES[0].id : '' } })}>
                  {VOICE_PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {p === 'mock' ? 'Simulated (mock)' : p === 'sarvam' ? 'Sarvam AI (your account)' : 'Other provider (your account)'}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField id="ag-voice" label="Voice" description={config.voice.provider === 'mock' ? undefined : "Enter the voice ID from your provider's dashboard."}>
                {config.voice.provider === 'mock' ? (
                  <NativeSelect value={config.voice.voiceId} onChange={(e) => set({ voice: { ...config.voice, voiceId: e.target.value } })}>
                    {MOCK_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <Input value={config.voice.voiceId} onChange={(e) => set({ voice: { ...config.voice, voiceId: e.target.value } })} />
                )}
              </FormField>
              <FormField id="ag-pers" label="Personality" className="sm:col-span-2">
                <TextArea value={config.personality} maxLength={500} onChange={(e) => set({ personality: e.target.value })} />
              </FormField>
            </div>
          </Section>
        </fieldset>
      )}

      {tab === 'conversation' && (
        <fieldset disabled={disabled} className="grid gap-4">
          <Section title="Conversation">
            <FormField id="ag-greet" label="Greeting">
              <TextArea value={config.greeting} maxLength={500} onChange={(e) => set({ greeting: e.target.value })} />
            </FormField>
            <FormField id="ag-sys" label="System instructions" description="How the agent should behave. Guardrails (no invented facts, opt-outs, disclosures) are always enforced on top.">
              <TextArea className="min-h-40" value={config.systemInstructions} maxLength={8000} onChange={(e) => set({ systemInstructions: e.target.value })} />
            </FormField>
            <StringListEditor label="Objectives" values={config.objectives} onChange={(objectives) => set({ objectives })} placeholder="e.g. Book a site visit" disabled={disabled} />
            <FormField id="ag-close" label="Closing message">
              <TextArea value={config.closingMessage} maxLength={500} onChange={(e) => set({ closingMessage: e.target.value })} />
            </FormField>
            <FormField id="ag-max" label="Maximum call duration (minutes)">
              <Input type="number" min={1} max={30} value={Math.round(config.maxCallDurationSeconds / 60)} onChange={(e) => set({ maxCallDurationSeconds: Math.min(1800, Math.max(60, Number(e.target.value) * 60)) })} />
            </FormField>
          </Section>
        </fieldset>
      )}

      {tab === 'qualification' && (
        <div className="grid gap-4">
          <Section title="Qualification questions" description="Asked one at a time. Questions already answered by the caller are skipped. Link a question to a CRM field to fill the lead automatically.">
            <QuestionsEditor questions={config.qualificationQuestions} onChange={(qualificationQuestions) => set({ qualificationQuestions })} disabled={disabled} />
          </Section>
          <Section title="Required information" description="What the agent must try to collect.">
            <div className="flex flex-wrap gap-3">
              {REQUIRED_INFO_KEYS.map((k) => (
                <label key={k} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={config.requiredInformation.includes(k)}
                    onChange={(e) => set({ requiredInformation: e.target.checked ? [...config.requiredInformation, k] : config.requiredInformation.filter((x) => x !== k) })}
                  />
                  {k}
                </label>
              ))}
            </div>
          </Section>
        </div>
      )}

      {tab === 'knowledge' && <KnowledgeTab orgId={orgId} agentId={a.id} config={config} set={set} disabled={disabled} />}

      {tab === 'rules' && (
        <fieldset disabled={disabled} className="grid gap-4">
          <Section title="Disclosures" description="Callers are always told they are speaking with an AI. If recording is on, the recording disclosure is said before any information is collected.">
            <FormField id="ag-ai" label="AI disclosure (required)">
              <Input value={config.disclosures.aiDisclosure} maxLength={300} onChange={(e) => set({ disclosures: { ...config.disclosures, aiDisclosure: e.target.value } })} />
            </FormField>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={config.disclosures.recordingEnabled} onChange={(e) => set({ disclosures: { ...config.disclosures, recordingEnabled: e.target.checked } })} /> Calls are recorded
            </label>
            {config.disclosures.recordingEnabled && (
              <FormField id="ag-rec" label="Recording disclosure">
                <Input value={config.disclosures.recordingDisclosure} maxLength={300} onChange={(e) => set({ disclosures: { ...config.disclosures, recordingDisclosure: e.target.value } })} />
              </FormField>
            )}
          </Section>
          <Section title="Human handoff">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={config.handoff.enabled} onChange={(e) => set({ handoff: { ...config.handoff, enabled: e.target.checked } })} /> Transfer to a human when asked
            </label>
            {config.handoff.enabled && (
              <>
                <StringListEditor label="Extra trigger phrases" values={config.handoff.triggers} onChange={(triggers) => set({ handoff: { ...config.handoff, triggers } })} placeholder="e.g. complaint" disabled={disabled} />
                <FormField id="ag-hmsg" label="Handoff message">
                  <Input value={config.handoff.message} maxLength={300} onChange={(e) => set({ handoff: { ...config.handoff, message: e.target.value } })} />
                </FormField>
                <FormField id="ag-hnum" label="Transfer number (E.164, optional)" description="Used by live calls in Phase 6.">
                  <Input value={config.handoff.transferNumber ?? ''} placeholder="+919876543210" onChange={(e) => set({ handoff: { ...config.handoff, transferNumber: e.target.value.trim() || null } })} />
                </FormField>
              </>
            )}
          </Section>
          <Section title="Appointments">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={config.appointments.enabled} onChange={(e) => set({ appointments: { ...config.appointments, enabled: e.target.checked } })} /> Offer appointments
            </label>
            {config.appointments.enabled && (
              <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
                <FormField id="ag-adur" label="Duration (min)">
                  <Input type="number" min={5} max={480} value={config.appointments.durationMinutes} onChange={(e) => set({ appointments: { ...config.appointments, durationMinutes: Number(e.target.value) || 30 } })} />
                </FormField>
                <FormField id="ag-ains" label="Instructions">
                  <Input value={config.appointments.instructions} maxLength={1000} onChange={(e) => set({ appointments: { ...config.appointments, instructions: e.target.value } })} />
                </FormField>
              </div>
            )}
          </Section>
        </fieldset>
      )}

      {tab === 'versions' && <VersionsTab orgId={orgId} agent={a} canPublish={canPublish} />}
      {tab === 'preview' && <PreviewTab orgId={orgId} agentId={a.id} dirty={dirty} />}

      {dirty && canManage && (
        <div className="sticky bottom-4 flex items-center justify-between gap-3 rounded-lg border bg-card p-3 shadow-lg">
          <span className="text-sm">You have unsaved changes.</span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => (setConfig(a.draftConfig), setMeta({ name: a.name, description: a.description ?? '', industry: a.industry ?? '', purpose: a.purpose ?? '' }))}>
              Discard
            </Button>
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              Save draft
            </Button>
          </div>
        </div>
      )}

      <Dialog open={publishing} onOpenChange={setPublishing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish {a.name}</DialogTitle>
            <DialogDescription>Publishing creates version {(a.currentVersion ?? 0) + 1}. Earlier versions stay available for rollback.</DialogDescription>
          </DialogHeader>
          {problems.length > 0 ? (
            <Alert variant="warning" title="Fix these first">
              <ul className="list-disc pl-4">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Alert>
          ) : (
            <FormField id="ag-note" label="Change note (optional)">
              <Input value={changeNote} maxLength={500} onChange={(e) => setChangeNote(e.target.value)} placeholder="What changed?" />
            </FormField>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPublishing(false)}>
              Cancel
            </Button>
            <Button disabled={problems.length > 0} loading={publish.isPending} onClick={() => publish.mutate()}>
              Publish
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        title="Archive this agent?"
        description="It stops counting toward your plan's agent limit. Versions and history are kept, and you can restore it later."
        confirmLabel="Archive"
        destructive
        loading={action.isPending}
        onConfirm={() => action.mutate('archive')}
      />
      {testing && <TestChatDialog orgId={orgId} agentId={a.id} target={testing} open={!!testing} onOpenChange={(o) => !o && setTesting(null)} />}
    </div>
  );
}
