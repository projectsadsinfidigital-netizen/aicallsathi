import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CONSENT_CHANNELS, type ConsentChannel, type ConsentRecordDTO, type SuppressionEntryDTO } from '@voxlead/shared-types';
import { ShieldCheck, Trash2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect } from '@/components/ui/primitives';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

const CHANNEL_LABEL: Record<ConsentChannel, string> = { voice: 'Voice calls', whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' };

/** Consent evidence per channel for one contact. Each channel is separate. */
export function ConsentPanel({ orgId, contactId, canEdit }: { orgId: string; contactId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const path = `/organizations/${orgId}/contacts/${contactId}/consents`;
  const key = ['org', orgId, 'consents', contactId];
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => api.get<ConsentRecordDTO[]>(path, signal) });
  const [open, setOpen] = React.useState(false);
  const [f, setF] = React.useState({ channel: 'voice' as ConsentChannel, purpose: '', evidence: '', policyVersion: '' });
  const record = useMutation({
    mutationFn: () => api.post<ConsentRecordDTO>(path, { ...f, policyVersion: f.policyVersion || undefined }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: key }), setOpen(false)),
  });
  const withdraw = useMutation({
    mutationFn: (id: string) => api.post(`${path}/${id}/withdraw`, { reason: 'Withdrawn by request' }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: key }), toast.success('Consent withdrawn')),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Consent</CardTitle>
        {canEdit && <Button size="sm" variant="outline" onClick={() => setOpen(true)}><ShieldCheck aria-hidden /> Record consent</Button>}
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-xs text-muted-foreground">Campaigns and workflows only call contacts with an active voice consent record. Record how consent was obtained; it is kept as evidence even after withdrawal.</p>
        {list.data?.length === 0 && <p className="text-muted-foreground">No consent recorded.</p>}
        {list.data?.map((c) => (
          <div key={c.id} className="rounded-md border p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{CHANNEL_LABEL[c.channel]} — {c.purpose}</span>
              {c.withdrawnAt ? <Badge variant="destructive">withdrawn</Badge> : <Badge variant="success">active</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              {c.evidence} · source {c.source}{c.policyVersion ? ` · policy ${c.policyVersion}` : ''} · {formatDateTime(c.grantedAt)}
              {c.withdrawnAt && ` · withdrawn ${formatDateTime(c.withdrawnAt)}`}
            </p>
            {canEdit && !c.withdrawnAt && <Button size="sm" variant="ghost" loading={withdraw.isPending} onClick={() => withdraw.mutate(c.id)}>Withdraw</Button>}
          </div>
        ))}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record consent</DialogTitle>
            <DialogDescription>Consent is per channel: voice consent does not cover WhatsApp, SMS or email.</DialogDescription>
          </DialogHeader>
          {record.error && <Alert variant="destructive" title={errorMessage(record.error)} />}
          <div className="grid gap-3">
            <FormField id="cs-ch" label="Channel">
              <NativeSelect value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value as ConsentChannel })}>
                {CONSENT_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
              </NativeSelect>
            </FormField>
            <FormField id="cs-purpose" label="Purpose"><Input value={f.purpose} maxLength={200} placeholder="e.g. Follow-up about property enquiry" onChange={(e) => setF({ ...f, purpose: e.target.value })} /></FormField>
            <FormField id="cs-ev" label="Evidence"><Input value={f.evidence} maxLength={2000} placeholder="e.g. Ticked consent box on website form, 12 Nov" onChange={(e) => setF({ ...f, evidence: e.target.value })} /></FormField>
            <FormField id="cs-pv" label="Policy version (optional)"><Input value={f.policyVersion} maxLength={50} onChange={(e) => setF({ ...f, policyVersion: e.target.value })} /></FormField>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!f.purpose || f.evidence.length < 5} loading={record.isPending} onClick={() => record.mutate()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** Organization-wide suppression list (compliance.manage). */
export function SuppressionListCard({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const path = `/organizations/${orgId}/suppression-list`;
  const key = ['org', orgId, 'suppression'];
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => api.get<SuppressionEntryDTO[]>(path, signal) });
  const [value, setValue] = React.useState('');
  const [reason, setReason] = React.useState('');
  const add = useMutation({
    mutationFn: () => api.post(path, { value, reason: reason || undefined }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: key }), setValue(''), setReason('')),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`${path}/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Suppression list</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">Numbers (with country code) and emails here are never contacted by calls, campaigns or workflows, whatever their consent status.</p>
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Phone or email" className="w-56" placeholder="+919876543210 or name@x.com" value={value} onChange={(e) => setValue(e.target.value)} />
          <Input aria-label="Reason" className="w-56" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button disabled={value.length < 3} loading={add.isPending} onClick={() => add.mutate()}>Add</Button>
        </div>
        <ul className="divide-y rounded-md border">
          {list.data?.length === 0 && <li className="p-2 text-muted-foreground">Empty.</li>}
          {list.data?.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-2 p-2">
              <span><span className="font-mono">{e.value}</span>{e.reason && <span className="text-muted-foreground"> — {e.reason}</span>}</span>
              <Button size="icon" variant="ghost" aria-label={`Remove ${e.value}`} onClick={() => remove.mutate(e.id)}><Trash2 aria-hidden /></Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
