import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SUPPORT_CATEGORIES, type SupportStatus, type SupportTicketDetailDTO, type SupportTicketDTO } from '@voxlead/shared-types';
import { LifeBuoy, Plus } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';

export const STATUS_LABELS: Record<SupportStatus, string> = { open: 'Waiting for AI Call Sathi', pending: 'Waiting for you', resolved: 'Resolved', closed: 'Closed' };
export const CATEGORY_LABELS: Record<string, string> = { question: 'Question', bug: 'Something is broken', billing: 'Billing', integration: 'Integration', feature_request: 'Feature request', account: 'Account' };
export const statusVariant = (s: SupportStatus) => (s === 'pending' ? 'warning' : s === 'open' ? 'default' : 'secondary');

/** Ticket conversation, shared by the customer page and the Superadmin inbox. */
export function TicketThread({ ticket, staffView }: { ticket: SupportTicketDetailDTO; staffView?: boolean }) {
  return (
    <ol className="space-y-2" aria-label="Ticket messages">
      {ticket.messages.map((m) => (
        <li
          key={m.id}
          className={cn('rounded-lg border p-3 text-sm', m.internal ? 'border-dashed border-warning bg-warning/10' : m.authorType === 'staff' ? 'bg-primary/5' : 'bg-muted/40', staffView === (m.authorType === 'staff') && 'ml-8')}
        >
          <p className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{m.authorName}</span>
            {formatDateTime(m.createdAt)}
            {m.internal && <Badge variant="warning">internal note</Badge>}
          </p>
          <p className="whitespace-pre-wrap break-words">{m.body}</p>
        </li>
      ))}
    </ol>
  );
}

function NewTicketDialog({ orgId, onClose, onCreated }: { orgId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [f, setF] = React.useState({ subject: '', category: 'question', priority: 'normal', body: '' });
  const create = useMutation({
    mutationFn: () => api.post<SupportTicketDetailDTO>(`/organizations/${orgId}/support/tickets`, f),
    onSuccess: (t) => (toast.success(`Ticket #${t.number} opened.`), qc.invalidateQueries({ queryKey: ['org', orgId, 'support'] }), onCreated(t.id), onClose()),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Contact AI Call Sathi support</DialogTitle>
          <DialogDescription>Never include passwords, API keys or provider credentials. Our team will never ask for them.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <div className="grid gap-3">
          <FormField id="st-subject" label="Subject">
            <Input value={f.subject} maxLength={200} onChange={(e) => setF({ ...f, subject: e.target.value })} />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="st-category" label="Category">
              <NativeSelect value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                {SUPPORT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
              </NativeSelect>
            </FormField>
            <FormField id="st-priority" label="Priority">
              <NativeSelect value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </NativeSelect>
            </FormField>
          </div>
          <FormField id="st-body" label="How can we help?">
            <textarea className="min-h-32 w-full rounded-md border bg-background p-2 text-sm" maxLength={10000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={f.subject.trim().length < 3 || !f.body.trim()} loading={create.isPending} onClick={() => create.mutate()}>Send</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TicketPanel({ orgId, ticketId }: { orgId: string; ticketId: string }) {
  const qc = useQueryClient();
  const [reply, setReply] = React.useState('');
  const q = useQuery({ queryKey: ['org', orgId, 'support', ticketId], queryFn: ({ signal }) => api.get<SupportTicketDetailDTO>(`/organizations/${orgId}/support/tickets/${ticketId}`, signal), refetchInterval: 30_000 });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['org', orgId, 'support'] });
  const send = useMutation({ mutationFn: () => api.post(`/organizations/${orgId}/support/tickets/${ticketId}/messages`, { body: reply }), onSuccess: () => (setReply(''), invalidate()), onError: (e) => toast.error(errorMessage(e)) });
  const close = useMutation({ mutationFn: () => api.post(`/organizations/${orgId}/support/tickets/${ticketId}/close`), onSuccess: invalidate, onError: (e) => toast.error(errorMessage(e)) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const t = q.data;
  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">#{t.number} · {t.subject}</h2>
          <p className="text-xs text-muted-foreground">{CATEGORY_LABELS[t.category]} · {t.priority} priority{t.prioritySupport ? ' · priority support' : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={statusVariant(t.status)}>{STATUS_LABELS[t.status]}</Badge>
          {t.status !== 'closed' && <Button size="sm" variant="outline" loading={close.isPending} onClick={() => close.mutate()}>Close ticket</Button>}
        </div>
      </div>
      <TicketThread ticket={t} />
      {t.status !== 'closed' && (
        <div className="space-y-2">
          <textarea aria-label="Reply" className="min-h-24 w-full rounded-md border bg-background p-2 text-sm" maxLength={10000} value={reply} onChange={(e) => setReply(e.target.value)} />
          <div className="flex justify-end">
            <Button size="sm" disabled={!reply.trim()} loading={send.isPending} onClick={() => send.mutate()}>Send reply</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function SupportPage() {
  const { membership, orgId } = useCurrentMembership();
  const allowed = can(membership, 'support.manage');
  const [creating, setCreating] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(null);
  const list = useQuery({ queryKey: ['org', orgId, 'support', 'list'], queryFn: ({ signal }) => api.get<SupportTicketDTO[]>(`/organizations/${orgId}/support/tickets`, signal), enabled: allowed });
  if (!allowed) {
    return (
      <>
        <PageHeader title="Support" />
        <EmptyState icon={LifeBuoy} title="Support tickets are restricted" description="Ask an owner, admin or manager to contact AI Call Sathi support." />
      </>
    );
  }
  const current = selected ?? list.data?.[0]?.id ?? null;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Support"
        description="Talk to the AI Call Sathi team. Available even if your subscription has lapsed or your organization is suspended."
        actions={<Button onClick={() => setCreating(true)}><Plus aria-hidden /> New ticket</Button>}
      />
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data ? (
        <Skeleton className="h-40 w-full" />
      ) : list.data.length === 0 ? (
        <EmptyState icon={LifeBuoy} title="No tickets yet" description="Questions, problems or feedback — open a ticket and we will get back to you." />
      ) : (
        <Card className="grid min-h-[28rem] md:grid-cols-[300px_1fr]">
          <ul className="border-b md:border-b-0 md:border-r" aria-label="Tickets">
            {list.data.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => setSelected(t.id)} className={cn('w-full border-b px-3 py-2 text-left hover:bg-muted/50', current === t.id && 'bg-muted')}>
                  <span className="block truncate text-sm font-medium">#{t.number} {t.subject}</span>
                  <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    {formatDateTime(t.lastMessageAt)}
                    <Badge variant={statusVariant(t.status)}>{STATUS_LABELS[t.status]}</Badge>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div>{current && <TicketPanel key={current} orgId={orgId} ticketId={current} />}</div>
        </Card>
      )}
      {creating && <NewTicketDialog orgId={orgId} onClose={() => setCreating(false)} onCreated={setSelected} />}
    </div>
  );
}
