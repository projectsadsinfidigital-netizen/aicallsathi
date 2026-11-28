import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_FIELD_TYPES,
  SCORING_CRITERIA,
  SCORING_CRITERION_LABELS,
  STAGE_KINDS,
  type CrmConfigDTO,
  type ScoringCriterion,
  type ScoringRuleDTO,
} from '@voxlead/shared-types';
import { ArrowDown, ArrowLeft, ArrowUp, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { crmBase, crmKeys, useCrmConfig, useInvalidateCrm } from '@/hooks/use-crm';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { SuppressionListCard } from './compliance';

const TABS = ['stages', 'tags', 'fields', 'scoring', 'compliance'] as const;
const TAB_LABELS = { stages: 'Pipeline stages', tags: 'Tags & sources', fields: 'Custom fields', scoring: 'Lead scoring', compliance: 'Suppression list' };
const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40);

function useConfigAction(orgId: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateCrm(orgId);
  return useMutation({
    mutationFn: async ({ method, path, body }: { method: 'post' | 'patch' | 'put' | 'delete'; path: string; body?: unknown }) => {
      const url = `${crmBase(orgId)}/${path}`;
      if (method === 'post') return api.post<CrmConfigDTO | undefined>(url, body);
      if (method === 'patch') return api.patch<CrmConfigDTO | undefined>(url, body);
      if (method === 'put') return api.put<CrmConfigDTO | undefined>(url, body);
      return api.delete<undefined>(url);
    },
    onSuccess: (data) => {
      if (data && 'stages' in data) queryClient.setQueryData(crmKeys.config(orgId), data);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

function StagesTab({ orgId, config }: { orgId: string; config: CrmConfigDTO }) {
  const action = useConfigAction(orgId);
  const [name, setName] = React.useState('');
  const stages = config.stages;
  const move = (i: number, dir: -1 | 1) => {
    const ids = stages.map((s) => s.id);
    [ids[i], ids[i + dir]] = [ids[i + dir]!, ids[i]!];
    action.mutate({ method: 'post', path: 'stages/reorder', body: { ids } });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pipeline stages</CardTitle>
        <CardDescription>
          Kinds: <b>open</b> (in progress), <b>won</b> (converted), <b>lost</b>, <b>dnc</b> (Do Not Contact — marks the contact as not to be contacted). Customizing stages needs the Custom pipelines feature (Business plan and above).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {stages.map((s, i) => (
          <div key={s.id} className={cn('flex flex-wrap items-center gap-2 rounded-md border p-2', s.archived && 'opacity-60')}>
            <input type="color" aria-label={`${s.name} color`} value={s.color} onChange={(e) => action.mutate({ method: 'patch', path: `stages/${s.id}`, body: { color: e.target.value } })} className="size-7 rounded" />
            <Input
              aria-label="Stage name"
              defaultValue={s.name}
              className="h-8 w-44"
              onBlur={(e) => e.target.value.trim() && e.target.value !== s.name && action.mutate({ method: 'patch', path: `stages/${s.id}`, body: { name: e.target.value } })}
            />
            <NativeSelect aria-label="Stage kind" className="h-8 w-24" value={s.kind} onChange={(e) => action.mutate({ method: 'patch', path: `stages/${s.id}`, body: { kind: e.target.value } })}>
              {STAGE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </NativeSelect>
            {s.isDefault ? (
              <Badge>Default</Badge>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => action.mutate({ method: 'patch', path: `stages/${s.id}`, body: { isDefault: true } })}>
                Make default
              </Button>
            )}
            {s.archived && <Badge variant="secondary">Archived</Badge>}
            <div className="ml-auto flex gap-1">
              <Button size="icon" variant="ghost" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </Button>
              <Button size="icon" variant="ghost" aria-label={`Move ${s.name} down`} disabled={i === stages.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown />
              </Button>
              <Button size="sm" variant="ghost" onClick={() => action.mutate({ method: 'patch', path: `stages/${s.id}`, body: { archived: !s.archived } })}>
                {s.archived ? 'Restore' : 'Archive'}
              </Button>
            </div>
          </div>
        ))}
        <form
          className="flex gap-2 pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            action.mutate({ method: 'post', path: 'stages', body: { key: slug(name), name } }, { onSuccess: () => setName('') });
          }}
        >
          <Input placeholder="New stage name" aria-label="New stage name" value={name} onChange={(e) => setName(e.target.value)} className="max-w-xs" />
          <Button type="submit" loading={action.isPending}>
            Add stage
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function TagsTab({ orgId, config }: { orgId: string; config: CrmConfigDTO }) {
  const action = useConfigAction(orgId);
  const [tag, setTag] = React.useState('');
  const [source, setSource] = React.useState('');
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Tags</CardTitle>
          <CardDescription>Team members can also create tags while editing leads or importing CSVs.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {config.tags.map((t) => (
              <span key={t.id} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-white" style={{ backgroundColor: t.color }}>
                {t.name}
                <button type="button" aria-label={`Delete tag ${t.name}`} onClick={() => action.mutate({ method: 'delete', path: `tags/${t.id}` })}>
                  <Trash2 className="size-3" />
                </button>
              </span>
            ))}
            {config.tags.length === 0 && <p className="text-sm text-muted-foreground">No tags yet.</p>}
          </div>
          <form
            className="flex gap-2 pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (tag.trim()) action.mutate({ method: 'post', path: 'tags', body: { name: tag } }, { onSuccess: () => setTag('') });
            }}
          >
            <Input placeholder="New tag" aria-label="New tag" value={tag} onChange={(e) => setTag(e.target.value)} />
            <Button type="submit">Add</Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Lead sources</CardTitle>
          <CardDescription>Where leads come from. Used for attribution and scoring.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {config.sources.map((s) => (
            <div key={s.id} className={cn('flex items-center justify-between rounded-md border px-3 py-1.5 text-sm', s.archived && 'opacity-60')}>
              <span>
                {s.name} <span className="text-xs text-muted-foreground">({s.key})</span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => action.mutate({ method: 'patch', path: `sources/${s.id}`, body: { archived: !s.archived } })}>
                {s.archived ? 'Restore' : 'Archive'}
              </Button>
            </div>
          ))}
          <form
            className="flex gap-2 pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (source.trim()) action.mutate({ method: 'post', path: 'sources', body: { key: slug(source), name: source } }, { onSuccess: () => setSource('') });
            }}
          >
            <Input placeholder="New source" aria-label="New source" value={source} onChange={(e) => setSource(e.target.value)} />
            <Button type="submit">Add</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function FieldsTab({ orgId, config }: { orgId: string; config: CrmConfigDTO }) {
  const action = useConfigAction(orgId);
  const [label, setLabel] = React.useState('');
  const [type, setType] = React.useState<(typeof CUSTOM_FIELD_TYPES)[number]>('text');
  const [options, setOptions] = React.useState('');
  const [required, setRequired] = React.useState(false);
  const needsOptions = type === 'select' || type === 'multiselect';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Custom lead fields</CardTitle>
        <CardDescription>Capture business-specific details (e.g. BHK, course, vehicle model). Needs the Custom fields feature (Growth plan and above). A field&apos;s key and type cannot change later.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {config.customFields.map((f) => (
          <div key={f.id} className={cn('flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm', f.archived && 'opacity-60')}>
            <span className="font-medium">{f.label}</span>
            <span className="text-xs text-muted-foreground">
              {f.key} · {f.fieldType}
              {f.options.length ? ` · ${f.options.join(', ')}` : ''}
            </span>
            {f.required && <Badge variant="outline">Required</Badge>}
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => action.mutate({ method: 'patch', path: `custom-fields/${f.id}`, body: { archived: !f.archived } })}>
              {f.archived ? 'Restore' : 'Archive'}
            </Button>
          </div>
        ))}
        {config.customFields.length === 0 && <p className="text-sm text-muted-foreground">No custom fields yet.</p>}
        <form
          className="grid gap-2 pt-2 sm:grid-cols-[1fr_10rem_auto_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (!label.trim()) return;
            action.mutate(
              {
                method: 'post',
                path: 'custom-fields',
                body: { key: slug(label), label, fieldType: type, required, options: needsOptions ? options.split(',').map((o) => o.trim()).filter(Boolean) : [] },
              },
              {
                onSuccess: () => {
                  setLabel('');
                  setOptions('');
                  setRequired(false);
                },
              },
            );
          }}
        >
          <Input placeholder="Field label" aria-label="Field label" value={label} onChange={(e) => setLabel(e.target.value)} />
          <NativeSelect aria-label="Field type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            {CUSTOM_FIELD_TYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </NativeSelect>
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Required
          </label>
          <Button type="submit">Add field</Button>
          {needsOptions && (
            <Input className="sm:col-span-4" placeholder="Options, comma separated (e.g. 1BHK, 2BHK, 3BHK)" aria-label="Options" value={options} onChange={(e) => setOptions(e.target.value)} />
          )}
        </form>
      </CardContent>
    </Card>
  );
}

type RuleDraft = Omit<ScoringRuleDTO, 'id' | 'position'> & { key: string };
const NEEDS_VALUES: ScoringCriterion[] = ['stage_in', 'location_in', 'timeline_in', 'call_outcome_in', 'source_in', 'tag_in'];

function ScoringTab({ orgId, config }: { orgId: string; config: CrmConfigDTO }) {
  const action = useConfigAction(orgId);
  const [rules, setRules] = React.useState<RuleDraft[]>(() => config.scoringRules.map((r) => ({ ...r, key: r.id })));
  const update = (i: number, patch: Partial<RuleDraft>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Lead scoring rules</CardTitle>
        <CardDescription>
          The score (0–100) is the sum of matching rules&apos; points. It is fully rule-based — never AI confidence alone. Saving rescores every lead. Editing rules needs the Advanced CRM feature (Growth plan and above).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {rules.map((r, i) => (
          <div key={r.key} className="grid gap-2 rounded-md border p-2 md:grid-cols-[1fr_12rem_1fr_5rem_auto]">
            <Input aria-label="Rule name" value={r.name} onChange={(e) => update(i, { name: e.target.value })} />
            <NativeSelect aria-label="Criterion" value={r.criterion} onChange={(e) => update(i, { criterion: e.target.value as ScoringCriterion, params: {} })}>
              {SCORING_CRITERIA.map((c) => (
                <option key={c} value={c}>
                  {SCORING_CRITERION_LABELS[c]}
                </option>
              ))}
            </NativeSelect>
            {NEEDS_VALUES.includes(r.criterion) ? (
              <Input
                aria-label="Values (comma separated)"
                placeholder={r.criterion === 'stage_in' ? 'stage keys, e.g. hot, qualified' : 'values, comma separated'}
                value={(r.params.values ?? []).join(', ')}
                onChange={(e) => update(i, { params: { values: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) } })}
              />
            ) : r.criterion === 'budget_at_least' ? (
              <Input aria-label="Minimum budget" type="number" min={0} value={r.params.amount ?? 0} onChange={(e) => update(i, { params: { amount: Number(e.target.value) } })} />
            ) : r.criterion === 'engagement_at_least' ? (
              <Input aria-label="Minimum interactions" type="number" min={1} value={r.params.count ?? 1} onChange={(e) => update(i, { params: { count: Number(e.target.value) } })} />
            ) : (
              <span className="self-center text-xs text-muted-foreground">No settings</span>
            )}
            <Input aria-label="Points" type="number" min={-100} max={100} value={r.points} onChange={(e) => update(i, { points: Number(e.target.value) })} />
            <div className="flex items-center gap-1">
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={r.active} onChange={(e) => update(i, { active: e.target.checked })} /> On
              </label>
              <Button size="icon" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
          </div>
        ))}
        <div className="flex gap-2 pt-2">
          <Button variant="outline" onClick={() => setRules((rs) => [...rs, { key: crypto.randomUUID(), name: 'New rule', criterion: 'has_requirements', params: {}, points: 10, active: true }])}>
            Add rule
          </Button>
          <Button
            loading={action.isPending}
            onClick={() =>
              action.mutate(
                { method: 'put', path: 'scoring-rules', body: { rules: rules.map(({ key: _k, ...r }) => r) } },
                { onSuccess: () => toast.success('Rules saved. Every lead was rescored.') },
              )
            }
          >
            Save & rescore
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function CrmSettingsPage() {
  const { membership, orgId } = useCurrentMembership();
  const config = useCrmConfig(orgId);
  const [tab, setTab] = React.useState<(typeof TABS)[number]>('stages');

  if (!can(membership, 'crm.configure')) {
    return <EmptyState title="Only owners and admins can configure the CRM." />;
  }
  if (config.error) return <ErrorState error={config.error} onRetry={() => config.refetch()} />;
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/o/${orgId}/leads`}>
          <ArrowLeft aria-hidden /> Leads
        </Link>
      </Button>
      <PageHeader title="CRM settings" description="Pipeline, tags, sources, custom fields and scoring." />
      {membership?.organization.status !== 'active' && <Alert variant="warning" title="This organization is suspended; settings are read-only." />}
      <div role="tablist" aria-label="CRM settings" className="flex flex-wrap gap-1 border-b">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn('-mb-px border-b-2 px-3 py-2 text-sm', tab === t ? 'border-primary font-medium' : 'border-transparent text-muted-foreground')}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>
      {!config.data ? (
        <Skeleton className="h-64 w-full" />
      ) : tab === 'stages' ? (
        <StagesTab orgId={orgId} config={config.data} />
      ) : tab === 'tags' ? (
        <TagsTab orgId={orgId} config={config.data} />
      ) : tab === 'fields' ? (
        <FieldsTab orgId={orgId} config={config.data} />
      ) : tab === 'compliance' ? (
        <SuppressionListCard orgId={orgId} />
      ) : (
        <ScoringTab key={config.data.scoringRules.map((r) => r.id).join()} orgId={orgId} config={config.data} />
      )}
    </div>
  );
}
