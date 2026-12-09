import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ConversationDTO,
  LeadPageDTO,
  MessageChannel,
  MessageDTO,
  MessageTemplateDTO,
  MessagingOptionsDTO,
  SendMessageResultDTO,
} from '@voxlead/shared-types';
import { MessageSquare, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { useLeads } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';

const O = (orgId: string) => `/organizations/${orgId}`;
export const CHANNEL_LABELS: Record<MessageChannel, string> = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' };
const EMPTY_OPTIONS: MessagingOptionsDTO = { whatsapp: [], sms: [], email: [] };

function useOptions(orgId: string, enabled: boolean) {
  return useQuery({ queryKey: ['org', orgId, 'messages', 'options'], queryFn: ({ signal }) => api.get<MessagingOptionsDTO>(`${O(orgId)}/messages/options`, signal), enabled });
}
function useTemplates(orgId: string) {
  return useQuery({ queryKey: ['org', orgId, 'message-templates'], queryFn: ({ signal }) => api.get<MessageTemplateDTO[]>(`${O(orgId)}/message-templates`, signal) });
}

/** Shows why a message was blocked (every failed compliance check). */
export function SendError({ error }: { error: unknown }) {
  if (!error) return null;
  const checks = error instanceof ApiError && error.code === 'MESSAGE_BLOCKED' ? ((error.details as { checks?: Array<{ name: string; ok: boolean; detail?: string }> })?.checks ?? []) : [];
  return (
    <Alert variant="destructive" title={errorMessage(error)}>
      {checks.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-xs">
          {checks.filter((c) => !c.ok).map((c) => (
            <li key={c.name}>{c.detail ?? c.name.replace(/_/g, ' ')}</li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

function StatusBadge({ m }: { m: MessageDTO }) {
  const v = m.status === 'failed' ? 'destructive' : m.status === 'read' || m.status === 'delivered' ? 'success' : 'secondary';
  return <Badge variant={v}>{m.status}</Badge>;
}

// ------------------------------------------------------------------ composer
function Composer({ orgId, conversation }: { orgId: string; conversation: ConversationDTO }) {
  const qc = useQueryClient();
  const templates = useTemplates(orgId);
  const [text, setText] = React.useState('');
  const [subject, setSubject] = React.useState('');
  const [templateId, setTemplateId] = React.useState('');
  const windowOpen = conversation.channel === 'whatsapp' && !!conversation.replyWindowEndsAt && new Date(conversation.replyWindowEndsAt) > new Date();
  const templateOnly = conversation.channel === 'whatsapp' && !windowOpen;
  const send = useMutation({
    mutationFn: () =>
      api.post<SendMessageResultDTO>(`${O(orgId)}/messages`, {
        channel: conversation.channel,
        providerAccountId: conversation.providerAccountId,
        conversationId: conversation.id,
        ...(templateId ? { templateId } : { text }),
        ...(conversation.channel === 'email' && subject && !templateId ? { subject } : {}),
      }),
    onSuccess: (r) => {
      if (r.message.status === 'failed') toast.error(r.message.error ?? 'The provider did not accept the message.');
      setText('');
      setTemplateId('');
      qc.invalidateQueries({ queryKey: ['org', orgId, 'conversations'] });
    },
  });
  const options = (templates.data ?? []).filter((t) => t.channel === conversation.channel);
  return (
    <div className="space-y-2 border-t p-3">
      <SendError error={send.error} />
      {conversation.channel === 'whatsapp' && (
        <p className="text-xs text-muted-foreground">
          {windowOpen ? `Free-form replies allowed until ${formatDateTime(conversation.replyWindowEndsAt!)}.` : 'The 24-hour reply window is closed — send an approved template.'}
        </p>
      )}
      <NativeSelect aria-label="Template" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
        <option value="">{templateOnly ? 'Choose an approved template' : 'No template (write a message)'}</option>
        {options.map((t) => (
          <option key={t.id} value={t.id}>{t.language ? `${t.name} (${t.language})` : t.name}</option>
        ))}
      </NativeSelect>
      {!templateId && !templateOnly && (
        <>
          {conversation.channel === 'email' && <Input aria-label="Subject" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />}
          <textarea
            aria-label="Message"
            className="min-h-20 w-full rounded-md border bg-background p-2 text-sm"
            placeholder="Write a message… ({{first_name}} works too)"
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </>
      )}
      <div className="flex justify-end">
        <Button size="sm" disabled={!(templateId || text.trim())} loading={send.isPending} onClick={() => send.mutate()}>
          <Send aria-hidden /> Send
        </Button>
      </div>
    </div>
  );
}

function Thread({ orgId, conversationId, canSend }: { orgId: string; conversationId: string; canSend: boolean }) {
  const q = useQuery({
    queryKey: ['org', orgId, 'conversations', conversationId],
    queryFn: ({ signal }) => api.get<{ conversation: ConversationDTO; messages: MessageDTO[] }>(`${O(orgId)}/conversations/${conversationId}/messages`, signal),
    refetchInterval: 10_000,
  });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const { conversation: c, messages } = q.data;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
        <div>
          <p className="font-medium">{c.contact.name}</p>
          <p className="text-xs text-muted-foreground">
            {CHANNEL_LABELS[c.channel]} · {c.address} · {c.providerName} ({c.environment})
          </p>
        </div>
        {c.leadId && (
          <Button size="sm" variant="outline" asChild>
            <Link to={`/o/${orgId}/leads/${c.leadId}`}>Open lead</Link>
          </Button>
        )}
      </div>
      <ol className="flex-1 space-y-2 overflow-y-auto p-3" aria-label="Messages">
        {messages.map((m) => (
          <li key={m.id} className={cn('max-w-[85%] rounded-lg p-2 text-sm', m.direction === 'outbound' ? 'ml-auto bg-primary/10' : 'bg-muted')}>
            {m.subject && <p className="font-medium">{m.subject}</p>}
            <p className="whitespace-pre-wrap break-words">{m.body}</p>
            <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
              {formatDateTime(m.createdAt)} {m.templateName && <Badge variant="outline">template: {m.templateName}</Badge>} {m.direction === 'outbound' && <StatusBadge m={m} />}
            </p>
            {m.error && <p className="text-xs text-destructive">{m.error}</p>}
          </li>
        ))}
      </ol>
      {canSend && <Composer orgId={orgId} conversation={c} />}
    </div>
  );
}

// ------------------------------------------------------------------ new message
function NewMessageDialog({ orgId, onClose, initialLeadId }: { orgId: string; onClose: () => void; initialLeadId?: string }) {
  const qc = useQueryClient();
  const options = useOptions(orgId, true);
  const templates = useTemplates(orgId);
  const [q, setQ] = React.useState('');
  const leads = useLeads(orgId, { q: q || undefined, pageSize: 10 });
  const [leadId, setLeadId] = React.useState(initialLeadId ?? '');
  const [channel, setChannel] = React.useState<MessageChannel>('whatsapp');
  const [accountId, setAccountId] = React.useState('');
  const [fromNumberId, setFromNumberId] = React.useState('');
  const [templateId, setTemplateId] = React.useState('');
  const [text, setText] = React.useState('');
  const [subject, setSubject] = React.useState('');
  const senders = (options.data ?? EMPTY_OPTIONS)[channel];
  const sender = senders.find((s) => s.accountId === accountId) ?? senders[0];
  const send = useMutation({
    mutationFn: () =>
      api.post<SendMessageResultDTO>(`${O(orgId)}/messages`, {
        channel,
        providerAccountId: sender!.accountId,
        leadId,
        ...(fromNumberId && channel === 'sms' ? { fromNumberId } : {}),
        ...(templateId ? { templateId } : { text, ...(channel === 'email' ? { subject } : {}) }),
      }),
    onSuccess: (r) => {
      if (r.message.status === 'failed') toast.error(r.message.error ?? 'The provider did not accept the message.');
      else toast.success('Message sent.');
      qc.invalidateQueries({ queryKey: ['org', orgId, 'conversations'] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Sent from your own provider account. The lead needs an active consent record for this channel; suppressed and Do Not Contact contacts are never messaged.</DialogDescription>
        </DialogHeader>
        <SendError error={send.error} />
        <div className="grid gap-3">
          {!initialLeadId && (
            <FormField id="nm-lead" label="Lead">
              <div className="grid gap-2">
                <Input placeholder="Search leads…" aria-label="Search leads" value={q} onChange={(e) => setQ(e.target.value)} />
                <NativeSelect aria-label="Lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
                  <option value="">Choose a lead</option>
                  {(leads.data as LeadPageDTO | undefined)?.items.map((l) => (
                    <option key={l.id} value={l.id}>{l.contact.name}{l.title ? ` — ${l.title}` : ''}</option>
                  ))}
                </NativeSelect>
              </div>
            </FormField>
          )}
          <FormField id="nm-channel" label="Channel">
            <NativeSelect value={channel} onChange={(e) => (setChannel(e.target.value as MessageChannel), setAccountId(''), setTemplateId(''), setFromNumberId(''))}>
              {(['whatsapp', 'sms', 'email'] as const).map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
            </NativeSelect>
          </FormField>
          {senders.length === 0 ? (
            <Alert variant="warning" title={`No connected account can send ${CHANNEL_LABELS[channel]}.`}>Connect one in Integrations (the AI Call Sathi Simulator works for testing).</Alert>
          ) : (
            <FormField id="nm-account" label="Send from">
              <NativeSelect value={sender?.accountId ?? ''} onChange={(e) => setAccountId(e.target.value)}>
                {senders.map((s) => <option key={s.accountId} value={s.accountId}>{s.accountName} ({s.environment})</option>)}
              </NativeSelect>
            </FormField>
          )}
          {channel === 'sms' && sender && (
            <FormField id="nm-from" label="From number">
              <NativeSelect value={fromNumberId} onChange={(e) => setFromNumberId(e.target.value)}>
                {sender.numbers.map((n) => <option key={n.id} value={n.id}>{n.e164}</option>)}
              </NativeSelect>
            </FormField>
          )}
          <FormField id="nm-template" label={channel === 'whatsapp' ? 'Approved template' : 'Template (optional)'} description={channel === 'whatsapp' ? 'Business-initiated WhatsApp messages must use a template approved in your WhatsApp account.' : undefined}>
            <NativeSelect value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">{channel === 'whatsapp' ? 'Choose a template' : 'No template'}</option>
              {(templates.data ?? []).filter((t) => t.channel === channel).map((t) => <option key={t.id} value={t.id}>{t.language ? `${t.name} (${t.language})` : t.name}</option>)}
            </NativeSelect>
          </FormField>
          {!templateId && channel !== 'whatsapp' && (
            <>
              {channel === 'email' && (
                <FormField id="nm-subject" label="Subject">
                  <Input value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} />
                </FormField>
              )}
              <FormField id="nm-text" label="Message" description="Placeholders: {{first_name}}, {{last_name}}, {{name}}, {{company}}. Emails get an unsubscribe link automatically.">
                <textarea className="min-h-24 w-full rounded-md border bg-background p-2 text-sm" maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
              </FormField>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!leadId || !sender || !(templateId || (channel !== 'whatsapp' && text.trim() && (channel !== 'email' || subject.trim())))} loading={send.isPending} onClick={() => send.mutate()}>
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ templates
function TemplatesPanel({ orgId, canSend, canSync }: { orgId: string; canSend: boolean; canSync: boolean }) {
  const qc = useQueryClient();
  const templates = useTemplates(orgId);
  const options = useOptions(orgId, canSend);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['org', orgId, 'message-templates'] });
  const [form, setForm] = React.useState({ channel: 'sms' as 'sms' | 'email', name: '', subject: '', body: '' });
  const create = useMutation({
    mutationFn: () => api.post(`${O(orgId)}/message-templates`, { ...form, subject: form.channel === 'email' ? form.subject : undefined }),
    onSuccess: () => (toast.success('Template saved.'), setForm({ ...form, name: '', subject: '', body: '' }), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sync = useMutation({
    mutationFn: (accountId: string) => api.post<{ synced: number }>(`${O(orgId)}/integrations/${accountId}/sync-templates`),
    onSuccess: (r) => (toast.success(`${r.synced} approved template(s) synced.`), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const update = useMutation({
    mutationFn: ({ id, variables }: { id: string; variables: string[] }) => api.patch(`${O(orgId)}/message-templates/${id}`, { variables }),
    onSuccess: () => (toast.success('Parameters saved.'), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const archive = useMutation({ mutationFn: (id: string) => api.delete(`${O(orgId)}/message-templates/${id}`), onSuccess: invalidate, onError: (e) => toast.error(errorMessage(e)) });
  if (templates.error) return <ErrorState error={templates.error} onRetry={() => templates.refetch()} />;
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>Templates</CardTitle>
          {canSync && (options.data?.whatsapp ?? []).map((s) => (
            <Button key={s.accountId} size="sm" variant="outline" loading={sync.isPending} onClick={() => sync.mutate(s.accountId)}>
              <RefreshCw aria-hidden /> Sync WhatsApp templates — {s.accountName}
            </Button>
          ))}
        </CardHeader>
        <CardContent className="space-y-3">
          {templates.data?.length === 0 && <p className="text-sm text-muted-foreground">No templates yet.</p>}
          {templates.data?.map((t) => (
            <TemplateRow key={t.id} t={t} canEdit={canSend} onSaveVariables={(variables) => update.mutate({ id: t.id, variables })} onArchive={() => archive.mutate(t.id)} />
          ))}
        </CardContent>
      </Card>
      {canSend && (
        <Card>
          <CardHeader>
            <CardTitle>New SMS / email template</CardTitle>
            <CardDescription>WhatsApp templates are approved by Meta: create them in WhatsApp Manager, then sync.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <NativeSelect aria-label="Template channel" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value as 'sms' | 'email' })}>
              <option value="sms">SMS</option>
              <option value="email">Email</option>
            </NativeSelect>
            <Input aria-label="Template name" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            {form.channel === 'email' && <Input aria-label="Template subject" placeholder="Subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />}
            <textarea aria-label="Template text" className="min-h-24 rounded-md border bg-background p-2 text-sm" placeholder="Hi {{first_name}}, …" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
            <Button size="sm" disabled={!form.name.trim() || !form.body.trim() || (form.channel === 'email' && !form.subject.trim())} loading={create.isPending} onClick={() => create.mutate()}>
              Save template
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function TemplateRow({ t, canEdit, onSaveVariables, onArchive }: { t: MessageTemplateDTO; canEdit: boolean; onSaveVariables: (v: string[]) => void; onArchive: () => void }) {
  const [vars, setVars] = React.useState(t.variables);
  React.useEffect(() => setVars(t.variables), [t.variables]);
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          {t.name} <Badge variant="outline">{CHANNEL_LABELS[t.channel]}</Badge> {t.language && <Badge variant="outline">{t.language}</Badge>} {t.origin === 'synced' && <Badge variant="secondary">approved · synced</Badge>}
        </p>
        {canEdit && (
          <Button size="icon" variant="ghost" aria-label={`Archive ${t.name}`} onClick={onArchive}>
            <Trash2 aria-hidden />
          </Button>
        )}
      </div>
      {t.subject && <p className="text-muted-foreground">Subject: {t.subject}</p>}
      <p className="whitespace-pre-wrap">{t.body}</p>
      {t.channel === 'whatsapp' && vars.length > 0 && (
        <div className="grid gap-2">
          <p className="text-xs text-muted-foreground">Fill each parameter per lead — e.g. {'{{first_name}}'} or fixed text.</p>
          {vars.map((v, i) => (
            <Input key={i} aria-label={`Parameter ${i + 1}`} placeholder={`{{${i + 1}}}`} value={v} disabled={!canEdit} onChange={(e) => setVars(vars.map((x, j) => (j === i ? e.target.value : x)))} />
          ))}
          {canEdit && (
            <Button size="sm" variant="outline" className="justify-self-start" onClick={() => onSaveVariables(vars)}>
              Save parameters
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ page
export function MessagesPage() {
  const { membership, orgId } = useCurrentMembership();
  const canRead = can(membership, 'messages.read');
  const canSend = can(membership, 'messages.send') && membership?.organization.status === 'active';
  const [tab, setTab] = React.useState<'inbox' | 'templates'>('inbox');
  const [channel, setChannel] = React.useState<MessageChannel | ''>('');
  const [selected, setSelected] = React.useState<string | null>(null);
  const [composing, setComposing] = React.useState(false);
  const list = useQuery({
    queryKey: ['org', orgId, 'conversations', 'list', channel],
    queryFn: ({ signal }) => api.get<ConversationDTO[]>(`${O(orgId)}/conversations${channel ? `?channel=${channel}` : ''}`, signal),
    enabled: canRead,
    refetchInterval: 15_000,
  });
  if (!canRead) {
    return (
      <>
        <PageHeader title="Messages" />
        <EmptyState icon={MessageSquare} title="Messages are restricted" description="Ask an owner or admin for access to conversations." />
      </>
    );
  }
  return (
    <div className="space-y-4">
      <PageHeader
        title="Messages"
        description="WhatsApp, SMS and email through your own provider accounts. Every message is checked for channel consent, opt-outs and Do Not Contact before it is sent."
        actions={canSend && <Button onClick={() => setComposing(true)}><Plus aria-hidden /> New message</Button>}
      />
      <div className="flex gap-2" role="tablist">
        {(['inbox', 'templates'] as const).map((t) => (
          <Button key={t} role="tab" aria-selected={tab === t} size="sm" variant={tab === t ? 'default' : 'outline'} onClick={() => setTab(t)}>
            {t === 'inbox' ? 'Inbox' : 'Templates'}
          </Button>
        ))}
      </div>
      {tab === 'templates' ? (
        <TemplatesPanel orgId={orgId} canSend={canSend} canSync={can(membership, 'integrations.manage')} />
      ) : (
        <Card className="grid min-h-[32rem] md:grid-cols-[320px_1fr]">
          <div className="border-b md:border-b-0 md:border-r">
            <div className="p-3">
              <NativeSelect aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel | '')}>
                <option value="">All channels</option>
                {(['whatsapp', 'sms', 'email'] as const).map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
              </NativeSelect>
            </div>
            {list.error ? (
              <div className="p-3"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div>
            ) : !list.data ? (
              <Skeleton className="m-3 h-40" />
            ) : list.data.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">No conversations yet.</p>
            ) : (
              <ul aria-label="Conversations">
                {list.data.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => setSelected(c.id)} className={cn('w-full border-t px-3 py-2 text-left hover:bg-muted/50', selected === c.id && 'bg-muted')}>
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium">{c.contact.name}</span>
                        <span className="flex items-center gap-1">
                          <Badge variant="outline">{CHANNEL_LABELS[c.channel]}</Badge>
                          {c.unreadCount > 0 && <Badge>{c.unreadCount}</Badge>}
                        </span>
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{c.lastMessage?.body ?? c.address}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="min-h-[24rem]">
            {selected ? <Thread orgId={orgId} conversationId={selected} canSend={canSend} /> : <EmptyState icon={MessageSquare} title="Choose a conversation" description="Inbound WhatsApp and SMS messages appear here as they arrive." />}
          </div>
        </Card>
      )}
      {composing && <NewMessageDialog orgId={orgId} onClose={() => setComposing(false)} />}
    </div>
  );
}
