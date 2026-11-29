import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DemoCallTestResultDTO, PlatformSettingsDTO } from '@voxlead/shared-types';
import { AlertTriangle, CheckCircle2, Globe, KeyRound, PhoneCall, ShieldAlert, Smartphone, XCircle } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

const KEY = ['admin', 'settings'];
type Mode = PlatformSettingsDTO['integrationMode']['value'];

function Source({ source }: { source: 'env' | 'admin' }) {
  return <Badge variant="outline">{source === 'admin' ? 'set here' : 'from .env'}</Badge>;
}

function useSave<T>(path: string, method: 'put' | 'delete' = 'put') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => (method === 'put' ? api.put<PlatformSettingsDTO>(path, body) : api.delete<PlatformSettingsDTO>(path)),
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      qc.invalidateQueries({ queryKey: ['health'] });
      toast.success('Saved. It applies immediately.');
    },
  });
}

// ------------------------------------------------------------------ integration environment
const MODES: Array<{ value: Mode; title: string; body: string }> = [
  { value: 'mock', title: 'Simulator only', body: 'Customers can only use the built-in simulator. No real calls, messages or charges.' },
  { value: 'sandbox', title: 'Sandbox / trial', body: 'Customers can connect test or trial provider accounts (e.g. a Twilio trial) and make real test calls.' },
  { value: 'live', title: 'Live', body: 'Customers can connect live provider accounts. Real customers, real charges on their own accounts.' },
];

function IntegrationModeCard({ s }: { s: PlatformSettingsDTO }) {
  const save = useSave<{ mode: Mode | null; confirm?: string }>('/admin/settings/integration-mode');
  const [picked, setPicked] = React.useState<Mode>(s.integrationMode.value);
  const [confirm, setConfirm] = React.useState('');
  React.useEffect(() => setPicked(s.integrationMode.value), [s.integrationMode.value]);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><ShieldAlert className="size-5 text-violet-500" aria-hidden /> Integration environment</CardTitle>
          <CardDescription>The most “real” level your customers’ own integrations (Twilio, WhatsApp, email…) may use. Customers add their accounts in Dashboard → Integrations.</CardDescription>
        </div>
        <Source source={s.integrationMode.source} />
      </CardHeader>
      <CardContent className="space-y-3">
        {save.error && <Alert variant="destructive" title={errorMessage(save.error)} />}
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Integration environment">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={picked === m.value}
              onClick={() => setPicked(m.value)}
              className={cn('rounded-xl border p-3 text-left transition-colors', picked === m.value ? 'border-violet-600 bg-violet-500/10 ring-1 ring-violet-600' : 'hover:bg-muted/50', m.value === 'live' && picked === m.value && 'border-destructive bg-destructive/10 ring-destructive')}
            >
              <span className="block font-medium">{m.title}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{m.body}</span>
            </button>
          ))}
        </div>
        {picked === 'live' && s.integrationMode.value !== 'live' && (
          <FormField id="im-confirm" label="Type LIVE to confirm">
            <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="LIVE" className="max-w-40" />
          </FormField>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {s.integrationMode.source === 'admin' && (
            <Button variant="ghost" onClick={() => save.mutate({ mode: null })}>Use .env ({s.integrationMode.envDefault})</Button>
          )}
          <Button
            disabled={picked === s.integrationMode.value || (picked === 'live' && confirm !== 'LIVE')}
            loading={save.isPending}
            onClick={() => save.mutate({ mode: picked, ...(picked === 'live' ? { confirm } : {}) })}
          >
            Save environment
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ public URL
function PublicUrlCard({ s }: { s: PlatformSettingsDTO }) {
  const save = useSave<{ url: string | null }>('/admin/settings/public-url');
  const [url, setUrl] = React.useState(s.publicApiUrl.value ?? '');
  React.useEffect(() => setUrl(s.publicApiUrl.value ?? ''), [s.publicApiUrl.value]);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Globe className="size-5 text-violet-500" aria-hidden /> Public API URL</CardTitle>
          <CardDescription>The https:// address of this API that Twilio, WhatsApp and others call back. In development, paste your tunnel address (e.g. https://….trycloudflare.com).</CardDescription>
        </div>
        <Source source={s.publicApiUrl.source} />
      </CardHeader>
      <CardContent className="space-y-3">
        {save.error && <Alert variant="destructive" title={errorMessage(save.error)} />}
        <Input aria-label="Public API URL" placeholder="https://api.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
        <div className="flex flex-wrap justify-end gap-2">
          {s.publicApiUrl.source === 'admin' && <Button variant="ghost" onClick={() => save.mutate({ url: null })}>Use .env</Button>}
          <Button disabled={!url.trim() || url.trim() === s.publicApiUrl.value} loading={save.isPending} onClick={() => save.mutate({ url: url.trim() })}>Save URL</Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ demo-call line
function TestResult({ r }: { r: DemoCallTestResultDTO }) {
  const row = (ok: boolean, label: string, detail?: string, warn = false) => (
    <li className="flex items-start gap-2 text-sm">
      {ok ? (
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
      ) : warn ? (
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Warning" />
      ) : (
        <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      )}
      <span><span className="font-medium">{label}</span>{detail ? ` — ${detail}` : ''}</span>
    </li>
  );
  return (
    <ul className="space-y-1 rounded-lg border p-3" aria-label="Connection test">
      {row(r.account.ok, 'Twilio account', r.account.ok ? `${r.account.name ?? ''} (${r.account.type ?? ''}, ${r.account.status ?? ''})` : r.account.error)}
      {row(r.verify.ok, 'Verify service (SMS codes)', r.verify.ok ? r.verify.name : r.verify.error)}
      {row(
        r.fromNumber.ok,
        'Caller number',
        r.fromNumber.ok ? (r.fromNumber.kind === 'verified_caller_id' ? 'your verified caller ID (fine for testing; use a Twilio number for real visitors)' : 'a Twilio number in this account') : r.fromNumber.error,
        r.fromNumber.kind === 'unlisted',
      )}
    </ul>
  );
}

function DemoCallCard({ s }: { s: PlatformSettingsDTO }) {
  const d = s.demoCall;
  const save = useSave<object>('/admin/settings/demo-call');
  const clear = useSave<void>('/admin/settings/demo-call', 'delete');
  const test = useMutation({ mutationFn: () => api.post<DemoCallTestResultDTO>('/admin/settings/demo-call/test') });
  const init = () => ({ accountSid: d.accountSid ?? '', authToken: '', fromNumber: d.fromNumber ?? '', verifyServiceSid: d.verifyServiceSid ?? '' });
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init()), [d.accountSid, d.fromNumber, d.verifyServiceSid, d.authTokenHint]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = (mode: 'simulated' | 'live') => ({ mode, accountSid: f.accountSid, authToken: f.authToken || undefined, fromNumber: f.fromNumber, verifyServiceSid: f.verifyServiceSid });
  const onSaved = { onSuccess: () => setF((x) => ({ ...x, authToken: '' })) };
  const missing = save.error instanceof ApiError ? (save.error.details as { missing?: string[] } | undefined)?.missing : undefined;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><PhoneCall className="size-5 text-violet-500" aria-hidden /> Landing page demo-call line</CardTitle>
          <CardDescription>VoxLead’s <strong>own</strong> Twilio account, used only for “Get a free demo call” on the website. Never a customer’s account.</CardDescription>
        </div>
        <div className="flex gap-1">
          <Badge variant={d.mode === 'live' ? 'destructive' : 'secondary'}>{d.mode === 'live' ? 'Live calls' : 'Preview (in browser)'}</Badge>
          <Source source={d.source} />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {!s.encryptionReady && <Alert variant="warning" title="CREDENTIALS_ENCRYPTION_KEY is not set on the server, so the auth token cannot be stored." />}
        {(save.error || clear.error) && <Alert variant="destructive" title={errorMessage(save.error ?? clear.error)}>{missing?.length ? `Missing: ${missing.join(', ')}` : null}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="dc-sid" label="Account SID">
            <Input placeholder="AC…" value={f.accountSid} onChange={(e) => setF({ ...f, accountSid: e.target.value.trim() })} autoComplete="off" />
          </FormField>
          <FormField id="dc-token" label="Auth token" description={d.authTokenHint ? `Saved (${d.authTokenHint}). Leave empty to keep it.` : 'Stored encrypted. Never shown again.'}>
            <Input type="password" placeholder={d.authTokenHint ?? 'Paste the auth token'} value={f.authToken} onChange={(e) => setF({ ...f, authToken: e.target.value.trim() })} autoComplete="new-password" />
          </FormField>
          <FormField id="dc-from" label="Caller number" description="Your Twilio number (e.g. +1415…), or for testing your verified mobile with +91.">
            <Input placeholder="+14155550100" value={f.fromNumber} onChange={(e) => setF({ ...f, fromNumber: e.target.value.trim() })} autoComplete="off" />
          </FormField>
          <FormField id="dc-va" label="Verify Service SID" description="Twilio → Verify → Services (sends the SMS code).">
            <Input placeholder="VA…" value={f.verifyServiceSid} onChange={(e) => setF({ ...f, verifyServiceSid: e.target.value.trim() })} autoComplete="off" />
          </FormField>
        </div>
        {test.data && <TestResult r={test.data} />}
        {test.error && <Alert variant="destructive" title={errorMessage(test.error)} />}
        <div className="flex flex-wrap justify-between gap-2">
          <div className="flex gap-2">
            <Button variant="outline" loading={test.isPending} disabled={!d.accountSid || !d.authTokenHint} onClick={() => test.mutate()}>Test connection</Button>
            {d.source === 'admin' && <Button variant="ghost" loading={clear.isPending} onClick={() => clear.mutate()}>Use .env</Button>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" loading={save.isPending && save.variables && (save.variables as { mode: string }).mode === 'simulated'} onClick={() => save.mutate(body('simulated'), onSaved)}>
              Save (preview mode)
            </Button>
            <Button variant="destructive" loading={save.isPending && save.variables && (save.variables as { mode: string }).mode === 'live'} onClick={() => save.mutate(body('live'), onSaved)}>
              Save & turn on live calls
            </Button>
          </div>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <KeyRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Save first, then “Test connection” (it checks the account, Verify service and number — no call, no SMS). Live calls also need the Public API URL above, and only go out 9 am – 9 pm IST.
        </p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ test numbers
function DemoTestersCard({ s }: { s: PlatformSettingsDTO }) {
  const t = s.demoTesters;
  const save = useSave<{ numbers: string[]; ignoreHours: boolean; skipDailyLimits: boolean }>('/admin/settings/demo-testers');
  const init = () => ({ numbers: t.numbers.join(', '), ignoreHours: t.ignoreHours, skipDailyLimits: t.skipDailyLimits });
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init()), [t.numbers.join(','), t.ignoreHours, t.skipDailyLimits]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = f.numbers.split(/[,\n]/).map((n) => n.trim()).filter(Boolean);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Smartphone className="size-5 text-violet-500" aria-hidden /> Test numbers</CardTitle>
          <CardDescription>Your own phones for testing the live demo call. Visitors are never affected, and the SMS code is still required.</CardDescription>
        </div>
        {t.numbers.length > 0 && <Badge variant="warning">{t.numbers.length} active</Badge>}
      </CardHeader>
      <CardContent className="space-y-3">
        {save.error && <Alert variant="destructive" title={errorMessage(save.error)} />}
        <FormField id="dt-numbers" label="Mobile numbers (up to 5, comma separated)">
          <Input placeholder="98765 43210, +91 91234 56789" value={f.numbers} onChange={(e) => setF({ ...f, numbers: e.target.value })} />
        </FormField>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={f.ignoreHours} onChange={(e) => setF({ ...f, ignoreHours: e.target.checked })} />
          <span>Allow calls outside 9 am – 9 pm IST <span className="block text-xs text-muted-foreground">Only to these numbers. Real visitors are always called within calling hours.</span></span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={f.skipDailyLimits} onChange={(e) => setF({ ...f, skipDailyLimits: e.target.checked })} />
          <span>Skip the daily demo limits <span className="block text-xs text-muted-foreground">So you can test the same number many times. The hourly safety cap still applies.</span></span>
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          {t.numbers.length > 0 && (
            <Button variant="ghost" onClick={() => save.mutate({ numbers: [], ignoreHours: false, skipDailyLimits: false })}>Remove all</Button>
          )}
          <Button disabled={list.length === 0 || list.length > 5} loading={save.isPending} onClick={() => save.mutate({ numbers: list, ignoreHours: f.ignoreHours, skipDailyLimits: f.skipDailyLimits })}>
            Save test numbers
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function AdminSettingsPage() {
  const q = useQuery({ queryKey: KEY, queryFn: ({ signal }) => api.get<PlatformSettingsDTO>('/admin/settings', signal) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const s = q.data;
  return (
    <div className="space-y-4">
      <PageHeader title="Platform settings" description="Manage VoxLead’s environment and connections here instead of editing .env. Changes apply immediately and are recorded in the audit log." />
      <IntegrationModeCard s={s} />
      <PublicUrlCard s={s} />
      <DemoCallCard s={s} />
      <DemoTestersCard s={s} />
    </div>
  );
}
