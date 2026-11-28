import { useMutation } from '@tanstack/react-query';
import { formatMoney, type ConversationExtraction, type LeadPageDTO, type TestRunDTO } from '@voxlead/shared-types';
import { FlaskConical, Send } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Alert, Badge, Input, NativeSelect } from '@/components/ui/primitives';
import { agentsBase } from '@/hooks/use-agents';
import { useLeads } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

const TEMP_VARIANT = { hot: 'success', warm: 'warning', cold: 'secondary' } as const;

export function ExtractionPanel({ e }: { e: ConversationExtraction }) {
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-[8rem_1fr] gap-2 py-1 text-xs">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value ?? '—'}</dd>
    </div>
  );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={TEMP_VARIANT[e.leadTemperature]}>{e.leadTemperature}</Badge>
        <Badge variant="outline">{e.intent.replace(/_/g, ' ')}</Badge>
        <Badge variant="outline">Next: {e.nextAction.replace(/_/g, ' ')}</Badge>
      </div>
      <p className="text-sm">{e.summary}</p>
      <dl className="divide-y">
        {row('Budget', e.budget ? (e.budget.currency ? formatMoney(e.budget.amount * 100, e.budget.currency) : e.budget.raw) : null)}
        {row('Location', e.location)}
        {row('Requirements', e.requirements)}
        {row('Timeline', e.timeline === 'unknown' ? null : e.timeline.replace(/_/g, ' '))}
        {row('Appointment', e.appointmentInterest === null ? null : e.appointmentInterest ? 'Interested' : 'Not now')}
        {row('Callback time', e.callbackTime)}
        {row('Objections', e.objections.length ? e.objections.join(', ') : null)}
        {row('Unanswered', e.unansweredQuestions.length ? e.unansweredQuestions.join(' · ') : null)}
        {Object.entries(e.qualificationAnswers).map(([k, v]) => row(k, String(v)))}
      </dl>
    </div>
  );
}

function ApplyToLead({ orgId, agentId, run, onApplied }: { orgId: string; agentId: string; run: TestRunDTO; onApplied: (r: TestRunDTO) => void }) {
  const [q, setQ] = React.useState('');
  const leads = useLeads(orgId, { q: q || undefined, pageSize: 10 });
  const [leadId, setLeadId] = React.useState('');
  const apply = useMutation({
    mutationFn: () => api.post<TestRunDTO>(`${agentsBase(orgId)}/${agentId}/test-runs/${run.id}/apply-to-lead`, { leadId }),
    onSuccess: (r) => {
      toast.success('Lead updated. A note marked SIMULATED was added.');
      onApplied(r);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (run.appliedLeadId) return <p className="text-xs text-muted-foreground">Applied to a lead.</p>;
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <p className="text-xs font-medium">Apply this extraction to a CRM lead</p>
      <Input placeholder="Search leads…" aria-label="Search leads" value={q} onChange={(e) => setQ(e.target.value)} className="h-8" />
      <NativeSelect aria-label="Lead" value={leadId} onChange={(e) => setLeadId(e.target.value)} className="h-8">
        <option value="">Choose a lead</option>
        {(leads.data as LeadPageDTO | undefined)?.items.map((l) => (
          <option key={l.id} value={l.id}>
            {l.contact.name}
            {l.title ? ` — ${l.title}` : ''}
          </option>
        ))}
      </NativeSelect>
      <Button size="sm" disabled={!leadId} loading={apply.isPending} onClick={() => apply.mutate()}>
        Apply to lead
      </Button>
    </div>
  );
}

export function TestChatDialog({ orgId, agentId, target, open, onOpenChange }: { orgId: string; agentId: string; target: 'draft' | 'published'; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { membership } = useCurrentMembership();
  const [run, setRun] = React.useState<TestRunDTO | null>(null);
  const [text, setText] = React.useState('');
  const bottom = React.useRef<HTMLDivElement>(null);
  const start = useMutation({
    mutationFn: () => api.post<TestRunDTO>(`${agentsBase(orgId)}/${agentId}/test-runs`, { target }),
    onSuccess: setRun,
  });
  const send = useMutation({
    mutationFn: (t: string) => api.post<TestRunDTO>(`${agentsBase(orgId)}/${agentId}/test-runs/${run!.id}/messages`, { text: t }),
    onSuccess: (r) => {
      setRun(r);
      setText('');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  React.useEffect(() => {
    if (open && !run && !start.isPending) start.mutate();
    if (!open) {
      setRun(null);
      start.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  React.useEffect(() => {
    // Block body on purpose: newer browsers return a Promise from scroll methods,
    // and React would treat a returned value as the effect's cleanup function.
    void bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [run?.transcript.length]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FlaskConical className="size-4" aria-hidden /> Test conversation ({target})
          </DialogTitle>
          <DialogDescription>Type as the caller. This is a SIMULATED, rule-based conversation — no AI provider is called and no real call is made.</DialogDescription>
        </DialogHeader>
        {start.error && <Alert variant="destructive" title={errorMessage(start.error)} />}
        <div className="grid gap-4 md:grid-cols-[1fr_20rem]">
          <div className="flex min-h-[24rem] flex-col rounded-lg border">
            <div className="flex-1 space-y-2 overflow-y-auto p-3" aria-live="polite">
              {run?.transcript.map((t, i) => (
                <div key={i} className={cn('flex', t.role === 'caller' ? 'justify-end' : 'justify-start')}>
                  <div
                    className={cn(
                      'max-w-[85%] rounded-lg px-3 py-2 text-sm',
                      t.role === 'caller' ? 'bg-primary text-primary-foreground' : t.role === 'system' ? 'bg-muted italic text-muted-foreground' : 'bg-muted',
                    )}
                  >
                    {t.text}
                    {t.basis && t.role === 'agent' && <p className="mt-1 text-[10px] uppercase tracking-wide opacity-60">{t.basis.split(':')[0]}</p>}
                  </div>
                </div>
              ))}
              {run?.status === 'completed' && <p className="text-center text-xs text-muted-foreground">Conversation ended.</p>}
              <div ref={bottom} />
            </div>
            <form
              className="flex gap-2 border-t p-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim() && run) send.mutate(text.trim());
              }}
            >
              <Input aria-label="Caller message" placeholder={run?.status === 'completed' ? 'Conversation ended' : 'Say something as the caller…'} value={text} onChange={(e) => setText(e.target.value)} disabled={!run || run.status === 'completed'} autoFocus />
              <Button type="submit" size="icon" aria-label="Send" loading={send.isPending} disabled={!text.trim() || !run || run.status === 'completed'}>
                <Send />
              </Button>
            </form>
          </div>
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">Extracted information</h3>
            {run ? <ExtractionPanel e={run.extraction} /> : <p className="text-sm text-muted-foreground">Starting…</p>}
            {run && run.status === 'completed' && can(membership, 'leads.write') && <ApplyToLead orgId={orgId} agentId={agentId} run={run} onApplied={setRun} />}
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setRun(null);
                  start.mutate();
                }}
              >
                Restart
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
