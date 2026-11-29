import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CONSENT_CHANNELS,
  FORM_FIELD_MAPS,
  FORM_FIELD_TYPES,
  type ConsentChannel,
  type FormFieldDef,
  type WebsiteAnalyticsDTO,
  type WebsiteChatDTO,
  type WebsiteConsentConfig,
  type WebsiteDetailDTO,
  type WebsiteDTO,
  type WebsiteSubmissionDTO,
  type WebsiteVerifyResultDTO,
} from '@voxlead/shared-types';
import { Copy, Globe, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAgents } from '@/hooks/use-agents';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';

const B = (orgId: string) => `/organizations/${orgId}/websites`;
const key = (orgId: string, ...rest: string[]) => ['org', orgId, 'websites', ...rest];
const CHANNEL_LABELS: Record<ConsentChannel, string> = { voice: 'Calls', whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' };
const MAP_LABELS: Record<string, string> = { none: 'Extra detail', fullName: 'Full name', firstName: 'First name', lastName: 'Last name', email: 'Email', phone: 'Phone', company: 'Company', city: 'City', requirements: 'Requirements' };
const TABS = ['setup', 'forms', 'chatbot', 'submissions', 'chats', 'analytics'] as const;
type Tab = (typeof TABS)[number];

function useInvalidate(orgId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: key(orgId) });
}

function CopyBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex items-start gap-2">
        <code className="block flex-1 break-all rounded-md border bg-muted/50 p-2 text-xs">{value}</code>
        <Button size="icon" variant="ghost" aria-label={`Copy ${label}`} onClick={() => navigator.clipboard?.writeText(value).then(() => toast.success('Copied.'))}>
          <Copy aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** Consent checkbox settings shared by forms and the chatbot. */
function ConsentEditor({ value, onChange, disabled }: { value: WebsiteConsentConfig; onChange: (v: WebsiteConsentConfig) => void; disabled?: boolean }) {
  return (
    <fieldset className="space-y-2 rounded-md border p-3" disabled={disabled}>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={value.enabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} /> Ask visitors for consent to follow up
      </label>
      {value.enabled && (
        <>
          <div className="flex flex-wrap gap-3 text-sm">
            {CONSENT_CHANNELS.map((c) => (
              <label key={c} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={value.channels.includes(c)}
                  onChange={(e) => onChange({ ...value, channels: e.target.checked ? [...value.channels, c] : value.channels.filter((x) => x !== c) })}
                />
                {CHANNEL_LABELS[c]}
              </label>
            ))}
          </div>
          <textarea
            aria-label="Consent wording"
            className="min-h-16 w-full rounded-md border bg-background p-2 text-sm"
            placeholder="I agree that Acme may contact me on WhatsApp about my enquiry."
            maxLength={1000}
            value={value.text}
            onChange={(e) => onChange({ ...value, text: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">A consent record (with this exact wording as evidence) is created only when the visitor ticks the box. Website leads are never called or messaged automatically.</p>
        </>
      )}
    </fieldset>
  );
}

// ------------------------------------------------------------------ connect
function ConnectDialog({ orgId, onClose, onCreated }: { orgId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const invalidate = useInvalidate(orgId);
  const [name, setName] = React.useState('');
  const [domain, setDomain] = React.useState('');
  const create = useMutation({
    mutationFn: () => api.post<WebsiteDetailDTO>(B(orgId), { name, domain }),
    onSuccess: (w) => (invalidate(), onCreated(w.id), onClose()),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Connect a website</DialogTitle>
          <DialogDescription>Add one script tag to your existing website. The widget works only after you verify that you control the domain.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <div className="grid gap-3">
          <FormField id="ws-name" label="Name">
            <Input value={name} maxLength={120} placeholder="Main website" onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField id="ws-domain" label="Domain" description="For example acme.com — without https:// or a path.">
            <Input value={domain} maxLength={300} placeholder="acme.com" onChange={(e) => setDomain(e.target.value)} />
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim() || !domain.trim()} loading={create.isPending} onClick={() => create.mutate()}>Connect</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ setup
function SetupTab({ orgId, site, canManage, onRemoved }: { orgId: string; site: WebsiteDetailDTO; canManage: boolean; onRemoved: () => void }) {
  const invalidate = useInvalidate(orgId);
  const [confirmRemove, setConfirmRemove] = React.useState(false);
  const verify = useMutation({
    mutationFn: (method: 'dns_txt' | 'html_file' | 'simulated') => api.post<WebsiteVerifyResultDTO>(`${B(orgId)}/${site.id}/verify`, { method }),
    onSuccess: (r) => (r.verified ? toast.success('Domain verified.') : toast.error(r.error ?? 'Not verified yet.'), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const patch = useMutation({
    mutationFn: (body: object) => api.patch<WebsiteDetailDTO>(`${B(orgId)}/${site.id}`, body),
    onSuccess: () => (toast.success('Saved.'), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`${B(orgId)}/${site.id}`),
    onSuccess: () => (toast.success('Website removed. Its leads stay in the CRM.'), invalidate(), onRemoved()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>1. Verify the domain</CardTitle>
          <CardDescription>Proves you control {site.domain}. Use either method.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {site.verified ? (
            <Alert variant="success" title={`Verified ${site.verifiedAt ? formatDateTime(site.verifiedAt) : ''} (${site.verificationMethod?.replace('_', ' ')})`} />
          ) : (
            <>
              {site.lastCheckError && <Alert variant="warning" title="Not verified yet">{site.lastCheckError}</Alert>}
              <div className="space-y-2">
                <p className="text-sm font-medium">Option A — DNS TXT record</p>
                <CopyBox label="Host / name" value={site.verification.dnsRecordName} />
                <CopyBox label="Value" value={site.verification.dnsRecordValue} />
                {canManage && <Button size="sm" variant="outline" loading={verify.isPending && verify.variables === 'dns_txt'} onClick={() => verify.mutate('dns_txt')}>Check DNS record</Button>}
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Option B — verification file</p>
                <CopyBox label="File URL" value={site.verification.fileUrl} />
                <CopyBox label="File content" value={site.verification.fileContent} />
                {canManage && <Button size="sm" variant="outline" loading={verify.isPending && verify.variables === 'html_file'} onClick={() => verify.mutate('html_file')}>Check file</Button>}
              </div>
              {canManage && site.verification.simulationAllowed && (
                <div className="rounded-md border border-dashed p-3">
                  <p className="mb-2 text-xs text-muted-foreground">Test domain in mock mode: you can simulate verification.</p>
                  <Button size="sm" variant="outline" onClick={() => verify.mutate('simulated')}>Simulate verification</Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>2. Add the widget</CardTitle>
            <CardDescription>Paste before &lt;/body&gt; on every page. Forms appear where you add &lt;div data-voxlead-form="FORM_ID"&gt;&lt;/div&gt;.</CardDescription>
          </CardHeader>
          <CardContent>
            <CopyBox label="Embed snippet" value={site.embedSnippet} />
          </CardContent>
        </Card>
        {canManage && (
          <Card>
            <CardHeader>
              <CardTitle>Settings</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={site.analyticsEnabled} onChange={(e) => patch.mutate({ analyticsEnabled: e.target.checked })} /> Anonymous analytics (no cookies, no IP addresses)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={site.allowSubdomains} onChange={(e) => patch.mutate({ allowSubdomains: e.target.checked })} /> Also allow subdomains of {site.domain}
              </label>
              <div className="flex flex-wrap gap-2 pt-2">
                <Button size="sm" variant="outline" onClick={() => patch.mutate({ status: site.status === 'active' ? 'disabled' : 'active' })}>
                  {site.status === 'active' ? 'Disable widget' : 'Enable widget'}
                </Button>
                <Button size="sm" variant="destructive" onClick={() => setConfirmRemove(true)}>
                  <Trash2 aria-hidden /> Remove website
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
      {confirmRemove && (
        <Dialog open onOpenChange={(o) => !o && setConfirmRemove(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Remove {site.domain}?</DialogTitle>
              <DialogDescription>Deletes its forms, submissions, chats and analytics. Leads already created stay in the CRM.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmRemove(false)}>Cancel</Button>
              <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ forms
const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40) || 'field';
const newField = (over: Partial<FormFieldDef> = {}): FormFieldDef => ({ key: '', label: '', type: 'text', required: false, options: [], maps: 'none', ...over });
const STARTER_FIELDS: FormFieldDef[] = [
  newField({ label: 'Name', maps: 'fullName', required: true }),
  newField({ label: 'Email', type: 'email', maps: 'email', required: true }),
  newField({ label: 'Phone', type: 'phone', maps: 'phone' }),
  newField({ label: 'Message', type: 'textarea', maps: 'requirements' }),
];

/** Gives every field a unique key derived from its label. */
export function withKeys(fields: FormFieldDef[]): FormFieldDef[] {
  const used = new Set<string>();
  return fields.map((f) => {
    let k = f.key || slug(f.label);
    for (let i = 2; used.has(k); i++) k = `${slug(f.label).slice(0, 36)}_${i}`;
    used.add(k);
    return { ...f, key: k };
  });
}

function FormBuilder({ orgId, siteId, onDone }: { orgId: string; siteId: string; onDone: () => void }) {
  const invalidate = useInvalidate(orgId);
  const [name, setName] = React.useState('Contact us');
  const [fields, setFields] = React.useState<FormFieldDef[]>(STARTER_FIELDS);
  const [consent, setConsent] = React.useState<WebsiteConsentConfig>({ enabled: false, channels: [], text: '' });
  const update = (i: number, p: Partial<FormFieldDef>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...p } : f)));
  const create = useMutation({
    mutationFn: () => api.post(`${B(orgId)}/${siteId}/forms`, { name, fields: withKeys(fields), consent }),
    onSuccess: () => (toast.success('Form created.'), invalidate(), onDone()),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>New form</CardTitle>
        <CardDescription>Each submission creates a lead with source “Website”, or is added to the visitor’s existing open lead.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <Input aria-label="Form name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        <ol className="space-y-2">
          {fields.map((f, i) => (
            <li key={i} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_120px_140px_auto_auto] sm:items-center">
              <Input aria-label={`Field ${i + 1} label`} placeholder="Label" value={f.label} maxLength={120} onChange={(e) => update(i, { label: e.target.value })} />
              <NativeSelect aria-label={`Field ${i + 1} type`} value={f.type} onChange={(e) => update(i, { type: e.target.value as FormFieldDef['type'] })}>
                {FORM_FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={`Field ${i + 1} saves to`} value={f.maps} onChange={(e) => update(i, { maps: e.target.value as FormFieldDef['maps'] })}>
                {FORM_FIELD_MAPS.map((m) => <option key={m} value={m}>{MAP_LABELS[m]}</option>)}
              </NativeSelect>
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={f.required} onChange={(e) => update(i, { required: e.target.checked })} /> Required
              </label>
              <Button size="icon" variant="ghost" aria-label={`Remove field ${i + 1}`} disabled={fields.length === 1} onClick={() => setFields(fields.filter((_, j) => j !== i))}>
                <Trash2 aria-hidden />
              </Button>
              {f.type === 'select' && (
                <Input
                  className="sm:col-span-5"
                  aria-label={`Field ${i + 1} options`}
                  placeholder="Options, separated by commas"
                  value={f.options.join(', ')}
                  onChange={(e) => update(i, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })}
                />
              )}
            </li>
          ))}
        </ol>
        <Button size="sm" variant="outline" disabled={fields.length >= 25} onClick={() => setFields([...fields, newField()])}>
          <Plus aria-hidden /> Add field
        </Button>
        <ConsentEditor value={consent} onChange={setConsent} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onDone}>Cancel</Button>
          <Button disabled={!name.trim() || fields.some((f) => !f.label.trim())} loading={create.isPending} onClick={() => create.mutate()}>Create form</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FormsTab({ orgId, site, canManage }: { orgId: string; site: WebsiteDetailDTO; canManage: boolean }) {
  const invalidate = useInvalidate(orgId);
  const [building, setBuilding] = React.useState(false);
  const archive = useMutation({ mutationFn: (id: string) => api.delete(`${B(orgId)}/${site.id}/forms/${id}`), onSuccess: invalidate, onError: (e) => toast.error(errorMessage(e)) });
  if (building) return <FormBuilder orgId={orgId} siteId={site.id} onDone={() => setBuilding(false)} />;
  return (
    <div className="space-y-3">
      {canManage && (
        <Button size="sm" onClick={() => setBuilding(true)}>
          <Plus aria-hidden /> New form
        </Button>
      )}
      {site.forms.length === 0 && <p className="text-sm text-muted-foreground">No forms yet.</p>}
      {site.forms.map((f) => (
        <Card key={f.id}>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="text-base">{f.name}</CardTitle>
              <CardDescription>{f.fields.map((x) => x.label).join(' · ')}</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              {f.consent.enabled && <Badge variant="outline">consent: {f.consent.channels.map((c) => CHANNEL_LABELS[c]).join(', ')}</Badge>}
              {canManage && (
                <Button size="icon" variant="ghost" aria-label={`Archive ${f.name}`} onClick={() => archive.mutate(f.id)}>
                  <Trash2 aria-hidden />
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent>
            <CopyBox label="Place this where the form should appear" value={`<div data-voxlead-form="${f.id}"></div>`} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ chatbot
function ChatbotTab({ orgId, site, canManage }: { orgId: string; site: WebsiteDetailDTO; canManage: boolean }) {
  const invalidate = useInvalidate(orgId);
  const agents = useAgents(orgId, 'active');
  const published = (agents.data ?? []).filter((a) => a.currentVersion);
  const [c, setC] = React.useState(site.chatbot);
  React.useEffect(() => setC(site.chatbot), [site.chatbot]);
  const save = useMutation({
    mutationFn: () => api.patch<WebsiteDetailDTO>(`${B(orgId)}/${site.id}`, { chatbot: c }),
    onSuccess: () => (toast.success('Chatbot saved.'), invalidate()),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Website chatbot</CardTitle>
        <CardDescription>Answers visitors with a published AI agent (its FAQ, knowledge and qualification questions), then asks for contact details to create a lead.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {save.error && <Alert variant="destructive" title={errorMessage(save.error)} />}
        <fieldset className="grid gap-3" disabled={!canManage}>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={c.enabled} onChange={(e) => setC({ ...c, enabled: e.target.checked })} /> Show the chatbot on {site.domain}
          </label>
          <FormField id="cb-agent" label="Agent" description={published.length === 0 ? 'Publish an agent in AI Agents first.' : undefined}>
            <NativeSelect value={c.agentId ?? ''} onChange={(e) => setC({ ...c, agentId: e.target.value || null })}>
              <option value="">Choose a published agent</option>
              {published.map((a) => <option key={a.id} value={a.id}>{a.name} (v{a.currentVersion})</option>)}
            </NativeSelect>
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="cb-title" label="Button title">
              <Input value={c.title} maxLength={60} onChange={(e) => setC({ ...c, title: e.target.value })} />
            </FormField>
            <FormField id="cb-color" label="Colour">
              <Input type="color" value={c.color} onChange={(e) => setC({ ...c, color: e.target.value })} />
            </FormField>
          </div>
          <ConsentEditor value={c.consent} onChange={(consent) => setC({ ...c, consent })} />
        </fieldset>
        {canManage && (
          <div className="flex justify-end">
            <Button loading={save.isPending} onClick={() => save.mutate()}>Save chatbot</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ activity
const SUB_VARIANT = { created: 'success', duplicate: 'secondary', spam: 'outline', failed: 'destructive' } as const;

function SubmissionsTab({ orgId, siteId }: { orgId: string; siteId: string }) {
  const q = useQuery({ queryKey: key(orgId, siteId, 'submissions'), queryFn: ({ signal }) => api.get<WebsiteSubmissionDTO[]>(`${B(orgId)}/${siteId}/submissions`, signal) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-40 w-full" />;
  if (q.data.length === 0) return <p className="text-sm text-muted-foreground">No submissions yet.</p>;
  return (
    <Card>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Received</TableHead>
            <TableHead>Form</TableHead>
            <TableHead>Answers</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Lead</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {q.data.map((s) => (
            <TableRow key={s.id}>
              <TableCell className="whitespace-nowrap">{formatDateTime(s.receivedAt)}</TableCell>
              <TableCell>{s.formName}</TableCell>
              <TableCell className="max-w-sm truncate text-xs">{Object.entries(s.data).map(([k, v]) => `${k}: ${v}`).join(' · ')}</TableCell>
              <TableCell>
                <Badge variant={SUB_VARIANT[s.status]}>{s.status}</Badge> {s.consentGiven && <Badge variant="outline">consent</Badge>}
              </TableCell>
              <TableCell>{s.leadId ? <Link className="text-primary hover:underline" to={`/o/${orgId}/leads/${s.leadId}`}>Open</Link> : '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

function ChatsTab({ orgId, siteId }: { orgId: string; siteId: string }) {
  const q = useQuery({ queryKey: key(orgId, siteId, 'chats'), queryFn: ({ signal }) => api.get<WebsiteChatDTO[]>(`${B(orgId)}/${siteId}/chats`, signal) });
  const [open, setOpen] = React.useState<string | null>(null);
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-40 w-full" />;
  if (q.data.length === 0) return <p className="text-sm text-muted-foreground">No chats yet.</p>;
  return (
    <div className="space-y-2">
      {q.data.map((c) => (
        <Card key={c.id}>
          <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left" onClick={() => setOpen(open === c.id ? null : c.id)}>
            <span className="text-sm">{formatDateTime(c.createdAt)} · {c.messageCount} visitor message(s)</span>
            <span className="flex gap-1">
              <Badge variant="secondary">{c.status}</Badge>
              {c.leadId && <Badge variant="success">lead</Badge>}
            </span>
          </button>
          {open === c.id && (
            <CardContent className="space-y-2">
              {c.transcript.map((t, i) => (
                <p key={i} className={cn('max-w-[85%] rounded-lg p-2 text-sm', t.role === 'caller' ? 'ml-auto bg-primary/10' : 'bg-muted')}>{t.text}</p>
              ))}
              {c.leadId && <Link className="text-sm text-primary hover:underline" to={`/o/${orgId}/leads/${c.leadId}`}>Open lead</Link>}
            </CardContent>
          )}
        </Card>
      ))}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

function RankTable({ title, head, rows }: { title: string; head: [string, ...string[]]; rows: Array<[string, ...number[]]> }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No data yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>{head.map((h, i) => <TableHead key={h} className={i ? 'text-right' : undefined}>{h}</TableHead>)}</TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(([name, ...nums]) => (
                <TableRow key={name}>
                  <TableCell className="max-w-[16rem] truncate">{name}</TableCell>
                  {nums.map((n, i) => <TableCell key={i} className="text-right tabular-nums">{n}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function AnalyticsTab({ orgId, siteId }: { orgId: string; siteId: string }) {
  const [days, setDays] = React.useState(30);
  const q = useQuery({ queryKey: key(orgId, siteId, 'analytics', String(days)), queryFn: ({ signal }) => api.get<WebsiteAnalyticsDTO>(`${B(orgId)}/${siteId}/analytics?days=${days}`, signal), retry: false });
  return (
    <div className="space-y-4">
      <NativeSelect aria-label="Period" className="w-40" value={days} onChange={(e) => setDays(Number(e.target.value))}>
        <option value={7}>Last 7 days</option>
        <option value={30}>Last 30 days</option>
        <option value={90}>Last 90 days</option>
      </NativeSelect>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Visitors" value={q.data.totals.visitors} />
            <Stat label="Page views" value={q.data.totals.pageViews} />
            <Stat label="New leads" value={q.data.totals.leads} />
            <Stat label="Conversion rate" value={`${(q.data.totals.conversionRate * 100).toFixed(1)}%`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <RankTable title="Top pages" head={['Page', 'Views']} rows={q.data.topPages.map((p) => [p.path, p.views])} />
            <RankTable title="Referrers" head={['Site', 'Visits']} rows={q.data.topReferrers.map((r) => [r.host, r.visits])} />
            <RankTable title="UTM sources" head={['Source', 'Visits', 'Leads']} rows={q.data.utmSources.map((u) => [u.source, u.visits, u.leads])} />
            <RankTable title="Forms" head={['Form', 'Views', 'Submissions']} rows={q.data.forms.map((f) => [f.name, f.views, f.submissions])} />
          </div>
          <RankTable title="By day" head={['Date', 'Visitors', 'Page views', 'Leads']} rows={[...q.data.daily].reverse().map((d) => [d.date, d.visitors, d.pageViews, d.leads])} />
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ page
function SiteDetail({ orgId, siteId, canManage, onRemoved }: { orgId: string; siteId: string; canManage: boolean; onRemoved: () => void }) {
  const [tab, setTab] = React.useState<Tab>('setup');
  const q = useQuery({ queryKey: key(orgId, siteId), queryFn: ({ signal }) => api.get<WebsiteDetailDTO>(`${B(orgId)}/${siteId}`, signal) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const site = q.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map((t) => (
          <Button key={t} role="tab" aria-selected={tab === t} size="sm" variant={tab === t ? 'default' : 'outline'} onClick={() => setTab(t)}>
            {t[0]!.toUpperCase() + t.slice(1)}
          </Button>
        ))}
      </div>
      {tab === 'setup' && <SetupTab orgId={orgId} site={site} canManage={canManage} onRemoved={onRemoved} />}
      {tab === 'forms' && <FormsTab orgId={orgId} site={site} canManage={canManage} />}
      {tab === 'chatbot' && <ChatbotTab orgId={orgId} site={site} canManage={canManage} />}
      {tab === 'submissions' && <SubmissionsTab orgId={orgId} siteId={site.id} />}
      {tab === 'chats' && <ChatsTab orgId={orgId} siteId={site.id} />}
      {tab === 'analytics' && <AnalyticsTab orgId={orgId} siteId={site.id} />}
    </div>
  );
}

export function WebsitesPage() {
  const { membership, orgId } = useCurrentMembership();
  const canRead = can(membership, 'websites.read');
  const canManage = can(membership, 'websites.manage') && membership?.organization.status === 'active';
  const [connecting, setConnecting] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(null);
  const list = useQuery({ queryKey: key(orgId, 'list'), queryFn: ({ signal }) => api.get<WebsiteDTO[]>(B(orgId), signal), enabled: canRead });
  const current = selected ?? list.data?.[0]?.id ?? null;
  if (!canRead) {
    return (
      <>
        <PageHeader title="Website Integration" />
        <EmptyState icon={Globe} title="Website integration is restricted" description="Ask an owner or admin for access." />
      </>
    );
  }
  return (
    <div className="space-y-4">
      <PageHeader
        title="Website Integration"
        description="Add forms, a chatbot and anonymous analytics to your existing website with one script tag. Website leads go straight into the CRM and are never called or messaged automatically."
        actions={canManage && <Button onClick={() => setConnecting(true)}><Plus aria-hidden /> Connect website</Button>}
      />
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : list.data.length === 0 ? (
        <EmptyState icon={Globe} title="No websites connected" description="Connect your website, verify the domain, then paste the embed snippet." />
      ) : (
        <>
          <ul className="flex flex-wrap gap-2" aria-label="Websites">
            {list.data.map((w) => (
              <li key={w.id}>
                <button type="button" onClick={() => setSelected(w.id)} className={cn('flex items-center gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/50', current === w.id && 'border-primary bg-muted')}>
                  <span className="font-medium">{w.name}</span>
                  <span className="text-muted-foreground">{w.domain}</span>
                  {w.verified ? <Badge variant="success"><ShieldCheck aria-hidden className="mr-1 size-3" />verified</Badge> : <Badge variant="warning">not verified</Badge>}
                  {w.status === 'disabled' && <Badge variant="outline">disabled</Badge>}
                </button>
              </li>
            ))}
          </ul>
          {current && <SiteDetail key={current} orgId={orgId} siteId={current} canManage={canManage} onRemoved={() => setSelected(null)} />}
        </>
      )}
      {connecting && <ConnectDialog orgId={orgId} onClose={() => setConnecting(false)} onCreated={setSelected} />}
    </div>
  );
}
