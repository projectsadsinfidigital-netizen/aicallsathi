import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatMoney, type PlanDTO, type PlanFeatureDTO } from '@voxlead/shared-types';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

type Catalog = { plans: PlanDTO[]; features: PlanFeatureDTO[] };
const KEY = ['admin', 'plans'];

function useCatalog() {
  return useQuery({ queryKey: KEY, queryFn: ({ signal }) => api.get<Catalog>('/admin/billing/plans', signal) });
}
function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: KEY });
}

// ------------------------------------------------------------------ create
function NewPlanDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const invalidate = useInvalidate();
  const [f, setF] = React.useState({ key: '', name: '', description: '', trialDays: 14, sortOrder: 50, isPublic: true, isCustom: false });
  const create = useMutation({
    mutationFn: () => api.post<PlanDTO>('/admin/billing/plans', { ...f, description: f.description.trim() || undefined }),
    onSuccess: (p) => (toast.success('Plan created. Add prices and features next.'), invalidate(), onCreated(p.id), onClose()),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New plan</DialogTitle>
          <DialogDescription>The key cannot be changed later. New plans start with no features; set them after creating.</DialogDescription>
        </DialogHeader>
        {create.error && <Alert variant="destructive" title={errorMessage(create.error)} />}
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="np-key" label="Key" description="e.g. pro_plus">
              <Input value={f.key} maxLength={40} onChange={(e) => setF({ ...f, key: e.target.value.toLowerCase() })} />
            </FormField>
            <FormField id="np-name" label="Name">
              <Input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </FormField>
          </div>
          <FormField id="np-desc" label="Description">
            <Input value={f.description} maxLength={500} onChange={(e) => setF({ ...f, description: e.target.value })} />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="np-trial" label="Trial days">
              <Input type="number" min={0} max={90} value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: Number(e.target.value) })} />
            </FormField>
            <FormField id="np-sort" label="Sort order">
              <Input type="number" value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })} />
            </FormField>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isPublic} onChange={(e) => setF({ ...f, isPublic: e.target.checked })} /> Show on the pricing page and in checkout</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isCustom} onChange={(e) => setF({ ...f, isCustom: e.target.checked })} /> Custom plan (sold by sales, no self-serve checkout)</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.key || !f.name.trim()} loading={create.isPending} onClick={() => create.mutate()}>Create plan</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ details
function DetailsCard({ plan }: { plan: PlanDTO }) {
  const invalidate = useInvalidate();
  const init = () => ({ name: plan.name, description: plan.description ?? '', trialDays: plan.trialDays, sortOrder: plan.sortOrder, isPublic: plan.isPublic, isCustom: plan.isCustom });
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init()), [plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: (body: object) => api.patch(`/admin/billing/plans/${plan.id}`, body),
    onSuccess: () => (toast.success('Plan saved.'), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle>Details</CardTitle>
          <CardDescription>Key <code>{plan.key}</code></CardDescription>
        </div>
        <Button
          size="sm"
          variant={plan.status === 'active' ? 'outline' : 'default'}
          onClick={() => save.mutate({ status: plan.status === 'active' ? 'archived' : 'active' })}
        >
          {plan.status === 'active' ? 'Archive plan' : 'Re-activate plan'}
        </Button>
      </CardHeader>
      <CardContent className="grid gap-3">
        {plan.status === 'archived' && <Alert variant="warning" title="Archived: not offered to new customers. Existing subscribers keep it." />}
        <FormField id="pd-name" label="Name">
          <Input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </FormField>
        <FormField id="pd-desc" label="Description">
          <Input value={f.description} maxLength={500} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </FormField>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="pd-trial" label="Trial days">
            <Input type="number" min={0} max={90} value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: Number(e.target.value) })} />
          </FormField>
          <FormField id="pd-sort" label="Sort order">
            <Input type="number" value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })} />
          </FormField>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isPublic} onChange={(e) => setF({ ...f, isPublic: e.target.checked })} /> Public (pricing page and checkout)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isCustom} onChange={(e) => setF({ ...f, isCustom: e.target.checked })} /> Custom (contact sales)</label>
        <div className="flex justify-end">
          <Button
            size="sm"
            disabled={!f.name.trim()}
            loading={save.isPending}
            onClick={() => save.mutate({ ...f, description: f.description.trim() || null })}
          >
            Save details
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ prices
function PricesCard({ plan }: { plan: PlanDTO }) {
  const invalidate = useInvalidate();
  const [f, setF] = React.useState({ interval: 'month', currency: 'INR', amount: '', taxPercent: '18', replaceActive: true });
  const add = useMutation({
    mutationFn: () =>
      api.post(`/admin/billing/plans/${plan.id}/prices`, {
        interval: f.interval,
        currency: f.currency,
        amountMinor: Math.round(Number(f.amount) * 100),
        taxRateBps: Math.round(Number(f.taxPercent || 0) * 100),
        replaceActive: f.replaceActive,
      }),
    onSuccess: () => (toast.success('Price added.'), setF({ ...f, amount: '' }), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'archived' }) => api.patch(`/admin/billing/prices/${id}`, { status }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const amountOk = Number(f.amount) >= 1;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Prices</CardTitle>
        <CardDescription>Tax-inclusive. Amounts cannot be edited: add a new price instead. Existing subscribers keep the price they signed up with.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {plan.prices.length === 0 ? (
          <p className="text-sm text-muted-foreground">No prices yet{plan.isCustom ? ' (fine for a custom plan).' : '.'}</p>
        ) : (
          <ul className="space-y-2">
            {plan.prices.map((p) => (
              <li key={p.id} className={cn('flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm', p.status === 'archived' && 'opacity-60')}>
                <span>
                  <span className="font-medium">{formatMoney(p.amountMinor, p.currency)}</span> / {p.interval} · {p.currency}
                  {p.taxRateBps > 0 && <span className="text-muted-foreground"> · incl. {p.taxRateBps / 100}% tax</span>}
                </span>
                <span className="flex items-center gap-2">
                  <Badge variant={p.status === 'active' ? 'success' : 'secondary'}>{p.status}</Badge>
                  <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: p.id, status: p.status === 'active' ? 'archived' : 'active' })}>
                    {p.status === 'active' ? 'Archive' : 'Activate'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-2 rounded-md border border-dashed p-3 sm:grid-cols-4">
          <NativeSelect aria-label="Interval" value={f.interval} onChange={(e) => setF({ ...f, interval: e.target.value })}>
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </NativeSelect>
          <NativeSelect aria-label="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value, taxPercent: e.target.value === 'INR' ? '18' : '0' })}>
            <option value="INR">INR (Razorpay)</option>
            <option value="USD">USD (Stripe)</option>
          </NativeSelect>
          <Input aria-label="Amount" type="number" min={1} step="0.01" placeholder="Amount, e.g. 2499" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          <Input aria-label="Tax %" type="number" min={0} max={50} step="0.01" placeholder="Tax %" value={f.taxPercent} onChange={(e) => setF({ ...f, taxPercent: e.target.value })} />
          <label className="flex items-center gap-2 text-sm sm:col-span-3">
            <input type="checkbox" checked={f.replaceActive} onChange={(e) => setF({ ...f, replaceActive: e.target.checked })} /> Archive the current {f.interval === 'month' ? 'monthly' : 'yearly'} {f.currency} price
          </label>
          <Button size="sm" disabled={!amountOk} loading={add.isPending} onClick={() => add.mutate()}>
            <Plus aria-hidden /> Add price
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ features & limits
function EntitlementsCard({ plan, features }: { plan: PlanDTO; features: PlanFeatureDTO[] }) {
  const invalidate = useInvalidate();
  const init = () => ({
    features: { ...plan.entitlements.features },
    limits: Object.fromEntries(Object.entries(plan.entitlements.limits).map(([k, v]) => [k, v === null ? '' : String(v)])) as Record<string, string>,
  });
  const [s, setS] = React.useState(init);
  React.useEffect(() => setS(init()), [plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () =>
      api.put(`/admin/billing/plans/${plan.id}/entitlements`, {
        features: s.features,
        limits: Object.fromEntries(Object.entries(s.limits).map(([k, v]) => [k, v.trim() === '' ? null : Number(v)])),
      }),
    onSuccess: () => (toast.success('Features and limits saved. They apply to current subscribers immediately.'), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const bools = features.filter((f) => f.kind === 'boolean');
  const limits = features.filter((f) => f.kind === 'limit');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Features and limits</CardTitle>
        <CardDescription>Changes apply immediately to every organization on this plan. Leave a limit empty for unlimited.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          {bools.map((f) => (
            <label key={f.key} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={!!s.features[f.key]} onChange={(e) => setS({ ...s, features: { ...s.features, [f.key]: e.target.checked } })} />
              <span>
                {f.name}
                {f.description && <span className="block text-xs text-muted-foreground">{f.description}</span>}
              </span>
            </label>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {limits.map((f) => (
            <FormField key={f.key} id={`lim-${f.key}`} label={f.name}>
              <Input type="number" min={0} placeholder="Unlimited" value={s.limits[f.key] ?? ''} onChange={(e) => setS({ ...s, limits: { ...s.limits, [f.key]: e.target.value } })} />
            </FormField>
          ))}
        </div>
        <div className="flex justify-end">
          <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>Save features and limits</Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ page
export function AdminPlansPage() {
  const q = useCatalog();
  const [selected, setSelected] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const { plans, features } = q.data;
  const plan = plans.find((p) => p.id === selected) ?? plans[0];
  return (
    <div className="space-y-4">
      <PageHeader
        title="Plans"
        description="AI Call Sathi subscription plans, prices and entitlements. Every change is recorded in the audit log."
        actions={<Button onClick={() => setCreating(true)}><Plus aria-hidden /> New plan</Button>}
      />
      <ul className="flex flex-wrap gap-2" aria-label="Plans">
        {plans.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => setSelected(p.id)}
              className={cn('flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted/50', plan?.id === p.id && 'border-primary bg-muted', p.status === 'archived' && 'opacity-60')}
            >
              <span className="font-medium">{p.name}</span>
              {p.status === 'archived' && <Badge variant="secondary">archived</Badge>}
              {!p.isPublic && <Badge variant="outline">hidden</Badge>}
              {p.isCustom && <Badge variant="outline">custom</Badge>}
            </button>
          </li>
        ))}
      </ul>
      {plan && (
        <div key={plan.id} className="grid gap-4 lg:grid-cols-2">
          <DetailsCard plan={plan} />
          <PricesCard plan={plan} />
          <div className="lg:col-span-2">
            <EntitlementsCard plan={plan} features={features} />
          </div>
        </div>
      )}
      {creating && <NewPlanDialog onClose={() => setCreating(false)} onCreated={setSelected} />}
    </div>
  );
}
