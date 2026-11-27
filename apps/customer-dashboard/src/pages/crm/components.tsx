import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import {
  PURCHASE_TIMELINES,
  PURCHASE_TIMELINE_LABELS,
  type CrmConfigDTO,
  type CustomFieldDTO,
  type LeadDTO,
  type StageDTO,
} from '@voxlead/shared-types';
import { z } from 'zod';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Input, NativeSelect } from '@/components/ui/primitives';
import { crmBase, scoreVariant, useInvalidateCrm } from '@/hooks/use-crm';
import { ApiError, api, errorMessage } from '@/lib/api';

export function StageBadge({ stage }: { stage: Pick<StageDTO, 'name' | 'color'> }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium">
      <span className="size-2 rounded-full" style={{ backgroundColor: stage.color }} aria-hidden />
      {stage.name}
    </span>
  );
}

export function ScoreBadge({ score }: { score: number }) {
  return (
    <Badge variant={scoreVariant(score)} title="Rule-based lead score (0–100)" className="tabular-nums">
      {score}
    </Badge>
  );
}

/** Input for one custom field; values are strings/booleans/arrays the API coerces. */
export function CustomFieldInput({ field, value, onChange, id }: { field: CustomFieldDTO; value: unknown; onChange: (v: unknown) => void; id: string }) {
  switch (field.fieldType) {
    case 'boolean':
      return (
        <NativeSelect id={id} value={value === true ? 'true' : value === false ? 'false' : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'true')}>
          <option value="">—</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </NativeSelect>
      );
    case 'select':
      return (
        <NativeSelect id={id} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </NativeSelect>
      );
    case 'multiselect': {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div id={id} className="flex flex-wrap gap-1.5" role="group" aria-label={field.label}>
          {field.options.map((o) => {
            const on = selected.includes(o);
            return (
              <button
                type="button"
                key={o}
                aria-pressed={on}
                onClick={() => onChange(on ? selected.filter((x) => x !== o) : [...selected, o])}
                className={`rounded-md border px-2 py-1 text-xs ${on ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground'}`}
              >
                {o}
              </button>
            );
          })}
        </div>
      );
    }
    default:
      return (
        <Input
          id={id}
          type={field.fieldType === 'number' ? 'number' : field.fieldType === 'date' ? 'date' : field.fieldType === 'email' ? 'email' : field.fieldType === 'url' ? 'url' : 'text'}
          value={value === null || value === undefined ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? null : field.fieldType === 'number' ? Number(e.target.value) : e.target.value)}
        />
      );
  }
}

const newLeadForm = z.object({
  firstName: z.string().max(80),
  lastName: z.string().max(80),
  email: z.union([z.literal(''), z.email('Enter a valid email address')]),
  phone: z.string().max(40),
  company: z.string().max(120),
  title: z.string().max(200),
  stageId: z.string(),
  sourceId: z.string(),
  purchaseTimeline: z.enum(PURCHASE_TIMELINES),
});
type NewLeadForm = z.infer<typeof newLeadForm>;

export function NewLeadDialog({ orgId, config, open, onOpenChange }: { orgId: string; config: CrmConfigDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const invalidate = useInvalidateCrm(orgId);
  const [custom, setCustom] = React.useState<Record<string, unknown>>({});
  const [duplicate, setDuplicate] = React.useState<{ leadId: string } | null>(null);
  const fields = config.customFields.filter((f) => !f.archived);
  const defaultStage = config.stages.find((s) => s.isDefault && !s.archived) ?? config.stages[0];
  const form = useForm<NewLeadForm>({
    resolver: zodResolver(newLeadForm),
    defaultValues: { firstName: '', lastName: '', email: '', phone: '', company: '', title: '', stageId: defaultStage?.id ?? '', sourceId: '', purchaseTimeline: 'unknown' },
  });

  const create = useMutation({
    mutationFn: ({ v, allowDuplicate }: { v: NewLeadForm; allowDuplicate: boolean }) =>
      api.post<LeadDTO>(`${crmBase(orgId)}/leads`, {
        contact: { firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, company: v.company },
        title: v.title,
        stageId: v.stageId || undefined,
        sourceId: v.sourceId || undefined,
        purchaseTimeline: v.purchaseTimeline,
        customValues: Object.fromEntries(Object.entries(custom).filter(([, x]) => x !== null && x !== '')),
        allowDuplicate,
      }),
    onSuccess: (lead) => {
      invalidate();
      toast.success('Lead created.');
      close(false);
      navigate(`/o/${orgId}/leads/${lead.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'DUPLICATE_LEAD') setDuplicate(e.details as { leadId: string });
    },
  });

  function close(o: boolean) {
    onOpenChange(o);
    if (!o) {
      form.reset();
      setCustom({});
      setDuplicate(null);
      create.reset();
    }
  }

  const submit = (allowDuplicate: boolean) =>
    form.handleSubmit((v) => {
      if (!(v.firstName || v.lastName || v.email || v.phone || v.company)) {
        form.setError('firstName', { message: 'Enter at least a name, email, phone or company' });
        return;
      }
      create.mutate({ v, allowDuplicate });
    });

  const err = form.formState.errors;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit(false)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>New lead</DialogTitle>
            <DialogDescription>If the email or phone matches an existing contact, the lead is linked to it.</DialogDescription>
          </DialogHeader>
          {duplicate ? (
            <Alert variant="warning" title="This contact already has an open lead">
              <Link to={`/o/${orgId}/leads/${duplicate.leadId}`} onClick={() => close(false)}>
                Open the existing lead
              </Link>{' '}
              or create another lead for the same contact.
            </Alert>
          ) : (
            create.error && <Alert variant="destructive" title={errorMessage(create.error)} />
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="nl-first" label="First name" error={err.firstName?.message}>
              <Input autoFocus {...form.register('firstName')} />
            </FormField>
            <FormField id="nl-last" label="Last name">
              <Input {...form.register('lastName')} />
            </FormField>
            <FormField id="nl-email" label="Email" error={err.email?.message}>
              <Input type="email" {...form.register('email')} />
            </FormField>
            <FormField id="nl-phone" label="Phone" description="Local numbers use your organization's country code.">
              <Input type="tel" {...form.register('phone')} />
            </FormField>
            <FormField id="nl-company" label="Company">
              <Input {...form.register('company')} />
            </FormField>
            <FormField id="nl-title" label="Requirement / title">
              <Input placeholder="e.g. 3BHK in Pune" {...form.register('title')} />
            </FormField>
            <FormField id="nl-stage" label="Stage">
              <NativeSelect {...form.register('stageId')}>
                {config.stages.filter((s) => !s.archived).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id="nl-source" label="Source">
              <NativeSelect {...form.register('sourceId')}>
                <option value="">Manual entry</option>
                {config.sources.filter((s) => !s.archived && s.key !== 'manual').map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id="nl-timeline" label="Purchase timeline">
              <NativeSelect {...form.register('purchaseTimeline')}>
                {PURCHASE_TIMELINES.map((t) => (
                  <option key={t} value={t}>
                    {PURCHASE_TIMELINE_LABELS[t]}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {fields.map((f) => (
              <FormField key={f.id} id={`nl-cf-${f.key}`} label={`${f.label}${f.required ? ' *' : ''}`}>
                <CustomFieldInput id={`nl-cf-${f.key}`} field={f} value={custom[f.key]} onChange={(v) => setCustom((c) => ({ ...c, [f.key]: v }))} />
              </FormField>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>
              Cancel
            </Button>
            {duplicate ? (
              <Button type="button" onClick={submit(true)} loading={create.isPending}>
                Create anyway
              </Button>
            ) : (
              <Button type="submit" loading={create.isPending}>
                Create lead
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
