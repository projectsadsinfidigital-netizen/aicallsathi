import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEMO_LANGUAGE_INFO,
  SARVAM_FEMALE_SPEAKERS,
  SARVAM_OTHER_SPEAKERS,
  type DemoCallTestResultDTO,
  type DemoLanguage,
  type DemoVoiceTestResultDTO,
  type OtpTestResultDTO,
  type PlatformSettingsDTO,
} from '@voxlead/shared-types';
import { AlertTriangle, AudioLines, CheckCircle2, CreditCard, Globe, KeyRound, MessageSquareText, PhoneCall, Play, ShieldAlert, Smartphone, XCircle } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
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
  { value: 'live', title: 'Live', body: 'Customers can connect live provider accounts. Real customers, real charges on their own accounts. The simulator is turned off.' },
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
        {s.production && <p className="text-xs text-muted-foreground">Production server: the simulator is off. Customers connect their own provider accounts.</p>}
        <div className={cn('grid gap-2', s.production ? 'sm:grid-cols-2' : 'sm:grid-cols-3')} role="radiogroup" aria-label="Integration environment">
          {MODES.filter((m) => !(s.production && m.value === 'mock')).map((m) => (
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
          <CardDescription>AI Call Sathi’s <strong>own</strong> Twilio account, used only for “Get a free demo call” on the website. Never a customer’s account.</CardDescription>
        </div>
        <div className="flex gap-1">
          <Badge variant={d.mode === 'live' ? 'destructive' : 'secondary'}>{d.mode === 'live' ? 'Live calls' : s.production ? 'Off' : 'Preview (in browser)'}</Badge>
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
          <FormField
            id="dc-va"
            label={s.otpSms.provider === 'msg91' ? 'Verify Service SID (optional)' : 'Verify Service SID'}
            description={s.otpSms.provider === 'msg91' ? 'Not needed: MSG91 sends the SMS codes (see “SMS codes” below).' : 'Twilio → Verify → Services (sends the SMS code). Or turn on MSG91 below.'}
          >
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
              {s.production ? 'Save (demo off)' : 'Save (preview mode)'}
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

// ------------------------------------------------------------------ subscription billing (Razorpay / Stripe)
type BillingMode = PlatformSettingsDTO['billing']['mode'];
const BILLING_MODES: Array<{ value: BillingMode; title: string; body: string }> = [
  { value: 'mock', title: 'Simulated', body: 'No real payments. Checkout is simulated (development only).' },
  { value: 'sandbox', title: 'Test mode', body: 'Razorpay / Stripe test keys. Test cards only, no real money.' },
  { value: 'live', title: 'Live', body: 'Live keys. Customers are charged real money.' },
];

function BillingCard({ s }: { s: PlatformSettingsDTO }) {
  const bl = s.billing;
  const save = useSave<object>('/admin/settings/billing');
  const clear = useSave<void>('/admin/settings/billing', 'delete');
  const init = () => ({ mode: bl.mode, confirm: '', rzpKeyId: bl.razorpay.keyId ?? '', rzpSecret: '', rzpWebhook: '', stripeKey: '', stripeWebhook: '' });
  const [f, setF] = React.useState(init);
  React.useEffect(() => setF(init()), [bl.mode, bl.razorpay.keyId, bl.razorpay.keySecretHint, bl.stripe.secretKeyHint]); // eslint-disable-line react-hooks/exhaustive-deps
  const needsConfirm = f.mode === 'live' && bl.mode !== 'live';
  const rzpTyped = f.rzpKeyId !== (bl.razorpay.keyId ?? '') || !!f.rzpSecret || !!f.rzpWebhook;
  const stripeTyped = !!f.stripeKey || !!f.stripeWebhook;
  const body = () => ({
    mode: f.mode,
    ...(needsConfirm ? { confirm: f.confirm } : {}),
    ...(rzpTyped ? { razorpay: { keyId: f.rzpKeyId || undefined, keySecret: f.rzpSecret || undefined, webhookSecret: f.rzpWebhook || undefined } } : {}),
    ...(stripeTyped ? { stripe: { secretKey: f.stripeKey || undefined, webhookSecret: f.stripeWebhook || undefined } } : {}),
  });
  const err = save.error ?? clear.error;
  const details = err instanceof ApiError ? (err.details as { provider?: string; missing?: string[]; expected?: string } | undefined) : undefined;
  const saved = (hint: string | null, what: string) => (hint ? `Saved (${hint}). Leave empty to keep it.` : `${what} Stored encrypted. Never shown again.`);
  const status = (active: boolean) => <Badge variant={active ? 'success' : 'secondary'}>{active ? 'Active' : 'Not active'}</Badge>;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><CreditCard className="size-5 text-violet-500" aria-hidden /> Subscription billing</CardTitle>
          <CardDescription>AI Call Sathi’s <strong>own</strong> Razorpay and Stripe accounts, used to charge customers for their plan. Payments are only confirmed by signed webhooks.</CardDescription>
        </div>
        <div className="flex gap-1">
          <Badge variant={bl.mode === 'live' ? 'destructive' : 'secondary'}>{BILLING_MODES.find((m) => m.value === bl.mode)?.title}</Badge>
          <Source source={bl.source} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!s.encryptionReady && <Alert variant="warning" title="CREDENTIALS_ENCRYPTION_KEY is not set on the server, so billing secrets cannot be stored." />}
        {err && (
          <Alert variant="destructive" title={errorMessage(err)}>
            {details?.missing?.length ? `${details.provider}: missing ${details.missing.join(', ')}` : details?.expected ? `${details.provider}: expected keys starting with ${details.expected}` : null}
          </Alert>
        )}
        <div className={cn('grid gap-2', s.production ? 'sm:grid-cols-2' : 'sm:grid-cols-3')} role="radiogroup" aria-label="Billing mode">
          {BILLING_MODES.filter((m) => !(s.production && m.value === 'mock')).map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={f.mode === m.value}
              onClick={() => setF({ ...f, mode: m.value })}
              className={cn('rounded-xl border p-3 text-left transition-colors', f.mode === m.value ? 'border-violet-600 bg-violet-500/10 ring-1 ring-violet-600' : 'hover:bg-muted/50', m.value === 'live' && f.mode === m.value && 'border-destructive bg-destructive/10 ring-destructive')}
            >
              <span className="block font-medium">{m.title}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{m.body}</span>
            </button>
          ))}
        </div>

        <fieldset className="space-y-3 rounded-xl border p-3">
          <legend className="flex items-center gap-2 px-1 text-sm font-medium">Razorpay (India, INR) {status(bl.razorpay.active)}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField id="rzp-key" label="Razorpay key id">
              <Input placeholder={f.mode === 'live' ? 'rzp_live_…' : 'rzp_test_…'} value={f.rzpKeyId} onChange={(e) => setF({ ...f, rzpKeyId: e.target.value.trim() })} autoComplete="off" />
            </FormField>
            <FormField id="rzp-secret" label="Razorpay key secret" description={saved(bl.razorpay.keySecretHint, 'Razorpay → Settings → API keys.')}>
              <Input type="password" placeholder={bl.razorpay.keySecretHint ?? ''} value={f.rzpSecret} onChange={(e) => setF({ ...f, rzpSecret: e.target.value.trim() })} autoComplete="new-password" />
            </FormField>
            <FormField id="rzp-webhook" label="Razorpay webhook secret" description={saved(bl.razorpay.webhookSecretHint, 'The secret you typed when adding the webhook.')}>
              <Input type="password" placeholder={bl.razorpay.webhookSecretHint ?? ''} value={f.rzpWebhook} onChange={(e) => setF({ ...f, rzpWebhook: e.target.value.trim() })} autoComplete="new-password" />
            </FormField>
          </div>
          {bl.razorpay.webhookUrl && <p className="text-xs text-muted-foreground">Webhook URL for Razorpay: <code className="break-all">{bl.razorpay.webhookUrl}</code></p>}
          {bl.razorpay.source === 'admin' && <Button variant="ghost" size="sm" onClick={() => save.mutate({ mode: f.mode, ...(needsConfirm ? { confirm: f.confirm } : {}), razorpay: null })}>Remove Razorpay keys</Button>}
        </fieldset>

        <fieldset className="space-y-3 rounded-xl border p-3">
          <legend className="flex items-center gap-2 px-1 text-sm font-medium">Stripe (international) {status(bl.stripe.active)}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="stripe-key" label="Stripe secret key" description={saved(bl.stripe.secretKeyHint, 'Stripe → Developers → API keys.')}>
              <Input type="password" placeholder={bl.stripe.secretKeyHint ?? (f.mode === 'live' ? 'sk_live_…' : 'sk_test_…')} value={f.stripeKey} onChange={(e) => setF({ ...f, stripeKey: e.target.value.trim() })} autoComplete="new-password" />
            </FormField>
            <FormField id="stripe-webhook" label="Stripe webhook signing secret" description={saved(bl.stripe.webhookSecretHint, 'Stripe → Developers → Webhooks (whsec_…).')}>
              <Input type="password" placeholder={bl.stripe.webhookSecretHint ?? 'whsec_…'} value={f.stripeWebhook} onChange={(e) => setF({ ...f, stripeWebhook: e.target.value.trim() })} autoComplete="new-password" />
            </FormField>
          </div>
          {bl.stripe.webhookUrl && <p className="text-xs text-muted-foreground">Webhook URL for Stripe: <code className="break-all">{bl.stripe.webhookUrl}</code></p>}
          {bl.stripe.source === 'admin' && <Button variant="ghost" size="sm" onClick={() => save.mutate({ mode: f.mode, ...(needsConfirm ? { confirm: f.confirm } : {}), stripe: null })}>Remove Stripe keys</Button>}
        </fieldset>

        {needsConfirm && (
          <FormField id="billing-confirm" label="Type LIVE to charge real money">
            <Input value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} placeholder="LIVE" className="max-w-40" />
          </FormField>
        )}
        <div className="flex flex-wrap justify-between gap-2">
          <div>{bl.source === 'admin' && <Button variant="ghost" loading={clear.isPending} onClick={() => clear.mutate()}>Use .env ({bl.envDefault})</Button>}</div>
          <Button variant={f.mode === 'live' ? 'destructive' : 'default'} disabled={needsConfirm && f.confirm !== 'LIVE'} loading={save.isPending} onClick={() => save.mutate(body(), { onSuccess: () => setF((x) => ({ ...x, confirm: '', rzpSecret: '', rzpWebhook: '', stripeKey: '', stripeWebhook: '' })) })}>
            Save billing
          </Button>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <KeyRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Test keys only work in test mode and live keys only in live mode. Add the webhook URL at the provider, then do one real payment and refund before inviting customers.
        </p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ SMS codes (MSG91)
function OtpSmsCard({ s }: { s: PlatformSettingsDTO }) {
  const o = s.otpSms;
  const save = useSave<object>('/admin/settings/otp');
  const [f, setF] = React.useState({ authKey: '', templateId: o.templateId ?? '', phone: '' });
  React.useEffect(() => setF((x) => ({ ...x, authKey: '', templateId: o.templateId ?? '' })), [o.templateId, o.authKeyHint, o.enabled]);
  const test = useMutation({ mutationFn: () => api.post<OtpTestResultDTO>('/admin/settings/otp/test', { phone: f.phone }) });
  const hasKey = !!f.authKey || !!o.authKeyHint;
  const body = (enabled: boolean) => ({ enabled, authKey: f.authKey || undefined, templateId: f.templateId || undefined });
  const missing = save.error instanceof ApiError ? (save.error.details as { missing?: string[] } | undefined)?.missing : undefined;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><MessageSquareText className="size-5 text-violet-500" aria-hidden /> SMS codes (OTP) — MSG91</CardTitle>
          <CardDescription>Sends the one-time codes for the demo call from AI Call Sathi’s <strong>own</strong> MSG91 account (cheaper and DLT-ready for Indian numbers). When off, Twilio Verify is used.</CardDescription>
        </div>
        <Badge variant={o.provider === 'msg91' ? 'success' : 'secondary'}>{o.provider === 'msg91' ? 'MSG91 on' : 'Twilio Verify'}</Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {!s.encryptionReady && <Alert variant="warning" title="CREDENTIALS_ENCRYPTION_KEY is not set on the server, so the auth key cannot be stored." />}
        {save.error && <Alert variant="destructive" title={errorMessage(save.error)}>{missing?.length ? `Missing: ${missing.join(', ')}` : null}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="otp-key" label="MSG91 auth key" description={o.authKeyHint ? `Saved (${o.authKeyHint}). Leave empty to keep it.` : 'MSG91 → API → Auth key. Stored encrypted. Never shown again.'}>
            <Input type="password" placeholder={o.authKeyHint ?? 'Paste the auth key'} value={f.authKey} onChange={(e) => setF({ ...f, authKey: e.target.value.trim() })} autoComplete="new-password" />
          </FormField>
          <FormField id="otp-template" label="OTP template ID" description="MSG91 → OTP → Templates. The DLT-approved text must contain ##OTP##.">
            <Input placeholder="e.g. 6512ab34cd56ef7890123456" value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value.trim() })} autoComplete="off" />
          </FormField>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <FormField id="otp-phone" label="Send a test code to">
            <Input className="w-48" placeholder="98765 43210" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          </FormField>
          <Button variant="outline" loading={test.isPending} disabled={!o.authKeyHint || !o.templateId || !f.phone.trim()} onClick={() => test.mutate()}>Send test SMS</Button>
        </div>
        {test.data && (test.data.ok ? <Alert variant="success" title="Code sent. Check the phone." /> : <Alert variant="destructive" title={`MSG91: ${test.data.error ?? 'failed'}`} />)}
        {test.error && <Alert variant="destructive" title={errorMessage(test.error)} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" loading={save.isPending && (save.variables as { enabled: boolean } | undefined)?.enabled === false} onClick={() => save.mutate(body(false))}>
            Save & use Twilio Verify
          </Button>
          <Button disabled={!hasKey || !f.templateId} loading={save.isPending && (save.variables as { enabled: boolean } | undefined)?.enabled === true} onClick={() => save.mutate(body(true))}>
            Save & use MSG91
          </Button>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <KeyRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Save first, then send a test code to your own phone. Used only for AI Call Sathi’s own codes, never for customers’ messages.
        </p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ demo-call voice (Sarvam)
const SAMPLE_LANGS: Array<{ code: DemoLanguage; label: string }> = (Object.keys(DEMO_LANGUAGE_INFO) as DemoLanguage[]).map((code) => ({ code, label: DEMO_LANGUAGE_INFO[code].label }));
const cap = (n: string) => n[0]!.toUpperCase() + n.slice(1);

function DemoVoiceCard({ s }: { s: PlatformSettingsDTO }) {
  const v = s.demoVoice;
  const save = useSave<object>('/admin/settings/demo-voice');
  const clear = useSave<void>('/admin/settings/demo-voice', 'delete');
  const [f, setF] = React.useState({ apiKey: '', speaker: v.speaker, language: 'hi-IN' as DemoLanguage });
  React.useEffect(() => setF((x) => ({ ...x, apiKey: '', speaker: v.speaker })), [v.speaker, v.apiKeyHint, v.enabled]);
  const sample = useMutation({
    mutationFn: () => api.post<DemoVoiceTestResultDTO>('/admin/settings/demo-voice/test', { speaker: f.speaker, language: f.language, apiKey: f.apiKey || undefined }),
    onSuccess: (r) => {
      if (r.ok && r.audio) void new Audio(`data:audio/wav;base64,${r.audio}`).play().catch(() => toast.error('The browser blocked audio playback.'));
    },
  });
  const hasKey = !!f.apiKey || !!v.apiKeyHint;
  const body = (enabled: boolean) => ({ enabled, speaker: f.speaker, apiKey: f.apiKey || undefined });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><AudioLines className="size-5 text-violet-500" aria-hidden /> Demo-call voice (Sarvam AI)</CardTitle>
          <CardDescription>Natural Indian-language voices for the live demo call, from AI Call Sathi’s <strong>own</strong> Sarvam account. If Sarvam fails, the call uses Twilio’s voice.</CardDescription>
        </div>
        <div className="flex gap-1">
          <Badge variant={v.enabled ? 'success' : 'secondary'}>{v.enabled ? 'Sarvam on' : 'Twilio voice'}</Badge>
          <Source source={v.source} />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {!s.encryptionReady && <Alert variant="warning" title="CREDENTIALS_ENCRYPTION_KEY is not set on the server, so the API key cannot be stored." />}
        {(save.error || clear.error) && <Alert variant="destructive" title={errorMessage(save.error ?? clear.error)} />}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="dv-key" label="Sarvam API key" description={v.apiKeyHint ? `Saved (${v.apiKeyHint}). Leave empty to keep it.` : 'From dashboard.sarvam.ai. Stored encrypted. Never shown again.'}>
            <Input type="password" placeholder={v.apiKeyHint ?? 'sk_…'} value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value.trim() })} autoComplete="new-password" />
          </FormField>
          <FormField id="dv-speaker" label="Voice">
            <NativeSelect value={f.speaker} onChange={(e) => setF({ ...f, speaker: e.target.value })}>
              <optgroup label="Female voices">{SARVAM_FEMALE_SPEAKERS.map((n) => <option key={n} value={n}>{cap(n)}</option>)}</optgroup>
              <optgroup label="More voices">{SARVAM_OTHER_SPEAKERS.map((n) => <option key={n} value={n}>{cap(n)}</option>)}</optgroup>
            </NativeSelect>
          </FormField>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <FormField id="dv-lang" label="Sample language">
            <NativeSelect className="w-44" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value as DemoLanguage })}>
              {SAMPLE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </NativeSelect>
          </FormField>
          <Button variant="outline" loading={sample.isPending} disabled={!hasKey} onClick={() => sample.mutate()}><Play className="size-4" aria-hidden /> Play sample</Button>
        </div>
        {sample.data && !sample.data.ok && <Alert variant="destructive" title={`Sarvam: ${sample.data.error ?? 'failed'}`} />}
        {sample.error && <Alert variant="destructive" title={errorMessage(sample.error)} />}
        <div className="flex flex-wrap justify-between gap-2">
          <div>{v.source === 'admin' && <Button variant="ghost" loading={clear.isPending} onClick={() => clear.mutate()}>Use .env</Button>}</div>
          <div className="flex gap-2">
            <Button variant="outline" loading={save.isPending && (save.variables as { enabled: boolean } | undefined)?.enabled === false} onClick={() => save.mutate(body(false))}>
              Save & use Twilio voice
            </Button>
            <Button disabled={!hasKey} loading={save.isPending && (save.variables as { enabled: boolean } | undefined)?.enabled === true} onClick={() => save.mutate(body(true))}>
              Save & use Sarvam voice
            </Button>
          </div>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <KeyRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Used only for the landing-page demo call, never for customers. Each sample and call uses a little Sarvam credit.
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
      <PageHeader title="Platform settings" description="Manage AI Call Sathi’s environment and connections here instead of editing .env. Changes apply immediately and are recorded in the audit log." />
      <IntegrationModeCard s={s} />
      <PublicUrlCard s={s} />
      <BillingCard s={s} />
      <DemoCallCard s={s} />
      <OtpSmsCard s={s} />
      <DemoVoiceCard s={s} />
      <DemoTestersCard s={s} />
    </div>
  );
}
