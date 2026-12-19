import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ConnectionTestResultDTO,
  IntegrationCatalogDTO,
  IntegrationEnvironment,
  LeadFormSubmissionDTO,
  ProviderAccountDetailDTO,
  ProviderAccountDTO,
  ProviderDefinitionDTO,
} from '@voxlead/shared-types';
import { CheckCircle2, ExternalLink, Plug, XCircle } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/app/AppShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { can, useCurrentMembership } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';

const base = (orgId: string) => `/organizations/${orgId}/integrations`;
const ENV_ORDER: IntegrationEnvironment[] = ['mock', 'sandbox', 'live'];
const CATEGORY_LABELS: Record<string, string> = { ai_voice: 'AI voice', telephony: 'Telephony', messaging: 'Messaging', lead_source: 'Lead sources', email: 'Email', other: 'Other' };

function EnvBadge({ env }: { env: IntegrationEnvironment }) {
  return <Badge variant={env === 'live' ? 'destructive' : env === 'sandbox' ? 'warning' : 'secondary'}>{env}</Badge>;
}
function StatusBadge({ status }: { status: ProviderAccountDTO['status'] }) {
  const v = { connected: 'success', error: 'destructive', pending: 'warning', disconnected: 'secondary' } as const;
  return <Badge variant={v[status]}>{status}</Badge>;
}

function useInvalidate(orgId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['org', orgId, 'integrations'] });
}

function reportTest(r: ConnectionTestResultDTO) {
  if (r.ok) toast.success(r.message);
  else toast.error(r.message);
}

function CredentialFields({ provider, values, onChange, secretsOnly }: { provider: ProviderDefinitionDTO; values: Record<string, string>; onChange: (v: Record<string, string>) => void; secretsOnly?: boolean }) {
  return (
    <>
      {provider.fields
        .filter((f) => !secretsOnly || f.secret)
        .map((f) => (
          <FormField key={f.key} id={`f-${provider.key}-${f.key}`} label={`${f.label}${f.required ? '' : ' (optional)'}`} description={f.help}>
            {f.options ? (
              <NativeSelect value={values[f.key] ?? ''} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}>
                <option value="">Choose…</option>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <Input
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                placeholder={f.placeholder}
                value={values[f.key] ?? ''}
                onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
              />
            )}
          </FormField>
        ))}
    </>
  );
}

function ConnectDialog({ orgId, provider, catalog, onClose }: { orgId: string; provider: ProviderDefinitionDTO; catalog: IntegrationCatalogDTO; onClose: () => void }) {
  const invalidate = useInvalidate(orgId);
  const allowed = provider.environments.filter((e) => ENV_ORDER.indexOf(e) <= ENV_ORDER.indexOf(catalog.maxEnvironment));
  const [environment, setEnvironment] = React.useState<IntegrationEnvironment | ''>(allowed[0] ?? '');
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [confirmLive, setConfirmLive] = React.useState(false);
  const connect = useMutation({
    mutationFn: () => {
      const credentials: Record<string, string> = {};
      const config: Record<string, string> = {};
      for (const f of provider.fields) if (values[f.key]) (f.secret ? credentials : config)[f.key] = values[f.key]!;
      return api.post<ConnectionTestResultDTO>(base(orgId), { provider: provider.key, environment, credentials, config, confirmLive });
    },
    onSuccess: (r) => {
      reportTest(r);
      invalidate();
      onClose();
    },
  });
  const missing = provider.fields.some((f) => f.required && !values[f.key]?.trim());
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Connect {provider.name}</DialogTitle>
          <DialogDescription>
            Use <b>your own</b> {provider.name} account. Credentials are encrypted on the AI Call Sathi server and never shown again. AI Call Sathi never asks for your account password.
          </DialogDescription>
        </DialogHeader>
        {connect.error && <Alert variant="destructive" title={errorMessage(connect.error)} />}
        {allowed.length === 0 ? (
          <Alert variant="warning" title="Not available on this server yet">
            This server only allows the <b>{catalog.maxEnvironment}</b> environment. Your administrator sets VOXLEAD_INTEGRATION_MODE to enable sandbox or live connections.
          </Alert>
        ) : (
          <div className="grid gap-4">
            <FormField id="conn-env" label="Environment" description="Sandbox = trial/test accounts. Live = real traffic and real charges on your provider account. AI Call Sathi never switches environments automatically.">
              <NativeSelect value={environment} onChange={(e) => setEnvironment(e.target.value as IntegrationEnvironment)}>
                {allowed.map((e) => (
                  <option key={e} value={e}>
                    {e}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {provider.credentialsHelp && <p className="text-xs text-muted-foreground">Where to find these: {provider.credentialsHelp}</p>}
            <CredentialFields provider={provider} values={values} onChange={setValues} />
            {provider.notes.map((n) => (
              <p key={n} className="text-xs text-muted-foreground">
                • {n}
              </p>
            ))}
            {environment === 'live' && (
              <label className="flex items-start gap-2 rounded-md border border-destructive/40 p-3 text-sm">
                <input type="checkbox" checked={confirmLive} onChange={(e) => setConfirmLive(e.target.checked)} className="mt-0.5" />
                I understand live mode sends real traffic and my provider will charge my account for usage. AI Call Sathi does not pay for provider usage.
              </label>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!environment || missing || (environment === 'live' && !confirmLive)} loading={connect.isPending} onClick={() => connect.mutate()}>
            Connect & test
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const PublicUrlContext = React.createContext<string | null>(null);

function InboundAgentSelect({ orgId, accountId, numberId, value }: { orgId: string; accountId: string; numberId: string; value: string | null }) {
  const invalidate = useInvalidate(orgId);
  const agents = useQuery({
    queryKey: ['org', orgId, 'agents', 'list', 'active'],
    queryFn: ({ signal }) => api.get<Array<{ id: string; name: string; status: string }>>(`/organizations/${orgId}/agents?status=active`, signal),
  });
  const set = useMutation({
    mutationFn: (inboundAgentId: string | null) => api.patch(`${base(orgId)}/${accountId}/numbers/${numberId}`, { inboundAgentId }),
    onSuccess: () => (toast.success('Inbound agent updated.'), invalidate()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <NativeSelect aria-label="Inbound agent" className="h-7 w-56 text-xs" value={value ?? ''} onChange={(e) => set.mutate(e.target.value || null)}>
      <option value="">No inbound agent</option>
      {agents.data?.filter((a) => a.status === 'published').map((a) => (
        <option key={a.id} value={a.id}>
          Inbound: {a.name}
        </option>
      ))}
    </NativeSelect>
  );
}

function InboundUrls({ numberId }: { numberId: string }) {
  const publicUrl = React.useContext(PublicUrlContext);
  if (!publicUrl) return <p className="text-xs text-muted-foreground">Set PUBLIC_API_URL on the server to receive inbound calls.</p>;
  return (
    <p className="text-xs text-muted-foreground">
      In your Twilio console, set this number&apos;s “A call comes in” webhook (HTTP POST) to{' '}
      <code className="break-all">{`${publicUrl}/api/v1/webhooks/voice/twilio/numbers/${numberId}/voice`}</code> and “Call status changes” to{' '}
      <code className="break-all">{`${publicUrl}/api/v1/webhooks/voice/twilio/status`}</code>.
    </p>
  );
}

/** Where the customer points their provider's webhooks (verified with their own secrets). */
function WebhookSetup({ account }: { account: ProviderAccountDTO }) {
  const publicUrl = React.useContext(PublicUrlContext);
  const url =
    account.provider === 'whatsapp_cloud' || account.provider === 'meta_lead_ads'
      ? `${publicUrl}/api/v1/webhooks/meta/${account.id}`
      : account.provider === 'google_ads_leads'
        ? `${publicUrl}/api/v1/webhooks/google-leads/${account.id}`
        : null;
  if (!url) return null;
  if (!publicUrl) return <Alert variant="warning" title="Set PUBLIC_API_URL on the server to receive webhooks from this provider." />;
  const how =
    account.provider === 'whatsapp_cloud'
      ? 'In your Meta app → WhatsApp → Configuration, set the callback URL below, enter your verify token, and subscribe to the "messages" field.'
      : account.provider === 'meta_lead_ads'
        ? 'In your Meta app → Webhooks (Page), set the callback URL below with your verify token, subscribe to "leadgen", and subscribe your Page to the app.'
        : 'In Google Ads → your lead form → Lead delivery → Webhook, paste the URL below and the same webhook key, then click "Send test data".';
  return (
    <div className="space-y-1">
      <h4 className="font-medium">Webhook</h4>
      <p className="text-xs text-muted-foreground">{how}</p>
      <code className="block break-all rounded bg-muted px-2 py-1 text-xs">{url}</code>
    </div>
  );
}

/** Exotel: where the customer's call flow sends audio so the AI can talk in real time. */
function VoiceStreamSetup({ orgId, account }: { orgId: string; account: ProviderAccountDTO }) {
  const stream = useQuery({
    queryKey: ['org', orgId, 'integrations', account.id, 'voice-stream'],
    queryFn: ({ signal }) => api.get<{ url: string | null }>(`${base(orgId)}/${account.id}/voice-stream`, signal),
  });
  const [appId, setAppId] = React.useState(account.config.appId ?? '');
  const invalidate = useInvalidate(orgId);
  const save = useMutation({
    mutationFn: () => api.patch(`${base(orgId)}/${account.id}`, { config: { appId } }),
    onSuccess: () => {
      toast.success('Call flow App ID saved.');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="space-y-1">
      <h4 className="font-medium">AI voice (real time)</h4>
      <p className="text-xs text-muted-foreground">
        In Exotel → App Bazaar, open your call flow, add a <strong>Voicebot</strong> step with the URL below, then a Hangup step. Put the flow&apos;s App ID in this
        account&apos;s settings. The AI hears and speaks through your connected Sarvam account.
      </p>
      {stream.data?.url ? (
        <code className="block break-all rounded bg-muted px-2 py-1 text-xs">{stream.data.url}</code>
      ) : (
        stream.isSuccess && <Alert variant="warning" title="Set the public API URL (Superadmin → Platform settings) to get the stream URL." />
      )}
      {!account.config.appId && <p className="text-xs text-warning">No call flow (App) ID yet — AI calls from this account will be refused until you add it.</p>}
      <div className="flex items-end gap-2">
        <FormField id={`exotel-app-${account.id}`} label="Call flow (App) ID">
          <Input value={appId} inputMode="numeric" placeholder="e.g. 123456" onChange={(e) => setAppId(e.target.value.trim())} />
        </FormField>
        <Button size="sm" variant="outline" loading={save.isPending} disabled={!appId || appId === (account.config.appId ?? '')} onClick={() => save.mutate()}>
          Save App ID
        </Button>
      </div>
    </div>
  );
}

function LeadSubmissions({ orgId, accountId }: { orgId: string; accountId: string }) {
  const subs = useQuery({
    queryKey: ['org', orgId, 'integrations', accountId, 'lead-submissions'],
    queryFn: ({ signal }) => api.get<LeadFormSubmissionDTO[]>(`${base(orgId)}/${accountId}/lead-submissions`, signal),
  });
  return (
    <div>
      <h4 className="mb-1 font-medium">Recent leads received</h4>
      {subs.data?.length === 0 && <p className="text-muted-foreground">None yet. New leads are never called or messaged automatically.</p>}
      <ul className="space-y-1">
        {subs.data?.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2">
            <Badge variant={s.status === 'failed' ? 'destructive' : s.status === 'duplicate' ? 'warning' : 'success'}>{s.status}</Badge>
            {s.isTest && <Badge variant="outline">test</Badge>}
            {s.leadId ? <Link to={`/o/${orgId}/leads/${s.leadId}`} className="hover:underline">Open lead</Link> : <span>{s.error}</span>}
            <span className="text-xs text-muted-foreground">{formatDateTime(s.receivedAt)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SmsUrls({ numberId }: { numberId: string }) {
  const publicUrl = React.useContext(PublicUrlContext);
  if (!publicUrl) return null;
  return (
    <p className="text-xs text-muted-foreground">
      To receive SMS replies, set this number&apos;s “A message comes in” webhook (HTTP POST) to <code className="break-all">{`${publicUrl}/api/v1/webhooks/sms/twilio/numbers/${numberId}`}</code>.
    </p>
  );
}

function AccountPanel({ orgId, account, provider, canManage }: { orgId: string; account: ProviderAccountDTO; provider?: ProviderDefinitionDTO; canManage: boolean }) {
  const invalidate = useInvalidate(orgId);
  const [open, setOpen] = React.useState(false);
  const [rotating, setRotating] = React.useState<'rotate' | 'reconnect' | null>(null);
  const [secrets, setSecrets] = React.useState<Record<string, string>>({});
  const [confirmDisconnect, setConfirmDisconnect] = React.useState(false);
  const [number, setNumber] = React.useState('');
  const detail = useQuery({
    queryKey: ['org', orgId, 'integrations', account.id],
    queryFn: ({ signal }) => api.get<ProviderAccountDetailDTO>(`${base(orgId)}/${account.id}`, signal),
    enabled: open,
  });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api.post<ConnectionTestResultDTO | ProviderAccountDetailDTO>(`${base(orgId)}/${account.id}/${path}`, body),
    onSuccess: (r) => {
      if ('ok' in r) reportTest(r);
      setRotating(null);
      setSecrets({});
      setConfirmDisconnect(false);
      setNumber('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnected = account.status === 'disconnected';
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {account.displayName} <EnvBadge env={account.environment} /> <StatusBadge status={account.status} />
          </CardTitle>
          <CardDescription>
            {account.providerName} · your own account
            {account.providerDetails.accountType ? ` · ${String(account.providerDetails.accountType)}` : ''}
            {account.lastTestedAt ? ` · tested ${formatDateTime(account.lastTestedAt)}` : ''}
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && !disconnected && (
            <Button size="sm" variant="outline" loading={act.isPending && act.variables?.path === 'test'} onClick={() => act.mutate({ path: 'test' })}>
              Test connection
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? 'Hide details' : 'Details'}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {account.lastError && <Alert variant="destructive" title={account.lastError} />}
        <div className="flex flex-wrap gap-1.5">
          {account.capabilities.map((c) => (
            <Badge key={c} variant="outline">
              {c.replace(/_/g, ' ')}
            </Badge>
          ))}
        </div>
        {Object.keys(account.credentialHints).length > 0 && (
          <p className="text-xs text-muted-foreground">
            Stored credentials: {Object.entries(account.credentialHints).map(([k, v]) => `${k} ${v}`).join(' · ')}
            {account.credentialsUpdatedAt ? ` (updated ${formatDateTime(account.credentialsUpdatedAt)})` : ''}
          </p>
        )}
        {open && (
          <div className="space-y-4 border-t pt-3">
            {canManage && (
              <div className="flex flex-wrap gap-2">
                {disconnected ? (
                  <Button size="sm" onClick={() => (account.environment === 'mock' ? act.mutate({ path: 'reconnect', body: { credentials: {} } }) : setRotating('reconnect'))}>
                    Reconnect
                  </Button>
                ) : (
                  <>
                    {provider && provider.fields.some((f) => f.secret) && (
                      <Button size="sm" variant="outline" onClick={() => setRotating('rotate')}>
                        Rotate credentials
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmDisconnect(true)}>
                      Disconnect
                    </Button>
                  </>
                )}
              </div>
            )}
            {rotating && provider && (
              <div className="grid gap-3 rounded-md border p-3">
                <p className="font-medium">{rotating === 'rotate' ? 'Enter the new credentials' : 'Enter credentials to reconnect'}</p>
                <CredentialFields provider={provider} values={secrets} onChange={setSecrets} secretsOnly />
                <div className="flex gap-2">
                  <Button size="sm" loading={act.isPending} onClick={() => act.mutate({ path: rotating, body: { credentials: secrets } })}>
                    Save & test
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRotating(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            {!disconnected && <WebhookSetup account={account} />}
            {!disconnected && canManage && account.provider === 'exotel' && <VoiceStreamSetup orgId={orgId} account={account} />}
            {account.category === 'lead_source' && <LeadSubmissions orgId={orgId} accountId={account.id} />}
            {account.category !== 'lead_source' && account.provider !== 'whatsapp_cloud' && account.provider !== 'sendgrid' && account.provider !== 'sarvam' && (
            <div>
              <h4 className="mb-1 font-medium">Phone numbers</h4>
              {detail.data?.phoneNumbers.length === 0 && <p className="text-muted-foreground">No numbers.</p>}
              <ul className="space-y-1">
                {detail.data?.phoneNumbers.map((n) => (
                  <li key={n.id} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums">{n.e164}</span>
                      <span className="text-muted-foreground">{n.friendlyName}</span>
                      <Badge variant="outline">{n.source}</Badge>
                      {n.voiceEnabled && <Badge variant="outline">voice</Badge>}
                      {n.smsEnabled && <Badge variant="outline">sms</Badge>}
                      {account.provider === 'twilio' && n.voiceEnabled && canManage && !disconnected && (
                        <InboundAgentSelect orgId={orgId} accountId={account.id} numberId={n.id} value={n.inboundAgentId} />
                      )}
                    </div>
                    {account.provider === 'twilio' && n.inboundAgentId && (
                      <InboundUrls numberId={n.id} />
                    )}
                    {account.provider === 'twilio' && n.smsEnabled && <SmsUrls numberId={n.id} />}
                  </li>
                ))}
              </ul>
              {canManage && !disconnected && account.capabilities.includes('phone_numbers') && (
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    act.mutate({ path: 'numbers', body: { e164: number.trim() } });
                  }}
                >
                  <Input className="max-w-56" placeholder="+918045678900" aria-label="Phone number (E.164)" value={number} onChange={(e) => setNumber(e.target.value)} />
                  <Button size="sm" variant="outline" type="submit" disabled={!number.trim()}>
                    Add number
                  </Button>
                </form>
              )}
            </div>
            )}
            <div>
              <h4 className="mb-1 font-medium">Recent activity & errors</h4>
              <ul className="space-y-1">
                {detail.data?.events.map((e) => (
                  <li key={e.id} className="flex items-start gap-2">
                    {e.ok ? <CheckCircle2 className="mt-0.5 size-4 text-success" aria-hidden /> : <XCircle className="mt-0.5 size-4 text-destructive" aria-hidden />}
                    <span>
                      {e.eventType.replace(/_/g, ' ')}
                      {e.message ? ` — ${e.message}` : ''} <span className="text-xs text-muted-foreground">{formatDateTime(e.createdAt)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-xs text-muted-foreground">Usage and charges for calls and messages are billed by the provider to your own account.</p>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirmDisconnect}
        onOpenChange={setConfirmDisconnect}
        title={`Disconnect ${account.displayName}?`}
        description="The stored credentials are permanently deleted from AI Call Sathi. Your account at the provider is not affected. History is kept."
        confirmLabel="Disconnect"
        destructive
        loading={act.isPending}
        onConfirm={() => act.mutate({ path: 'disconnect' })}
      />
    </Card>
  );
}

export function IntegrationsPage() {
  const { membership, orgId } = useCurrentMembership();
  const canRead = can(membership, 'integrations.read');
  const canManage = can(membership, 'integrations.manage') && membership?.organization.status === 'active';
  const catalog = useQuery({ queryKey: ['org', orgId, 'integrations', 'catalog'], queryFn: ({ signal }) => api.get<IntegrationCatalogDTO>(`${base(orgId)}/catalog`, signal), enabled: canRead });
  const accounts = useQuery({ queryKey: ['org', orgId, 'integrations', 'list'], queryFn: ({ signal }) => api.get<ProviderAccountDTO[]>(base(orgId), signal), enabled: canRead });
  const [connecting, setConnecting] = React.useState<ProviderDefinitionDTO | null>(null);

  if (!canRead) {
    return (
      <>
        <PageHeader title="Integrations" />
        <EmptyState icon={Plug} title="Integrations are restricted" description="Owners, admins and managers can view connected provider accounts." />
      </>
    );
  }
  if (catalog.error || accounts.error) return <ErrorState error={catalog.error ?? accounts.error} onRetry={() => (catalog.refetch(), accounts.refetch())} />;
  if (!catalog.data || !accounts.data) return <Skeleton className="h-96 w-full" />;
  const providers = catalog.data.providers;
  const categories = [...new Set(providers.map((p) => p.category))];

  return (
    <PublicUrlContext.Provider value={catalog.data.publicApiUrl}>
    <div className="space-y-6">
      <PageHeader title="Integrations" description="Connect your own provider accounts. You pay providers directly for usage; AI Call Sathi never bills or pays for it." />
      {catalog.data.maxEnvironment === 'mock' && (
        <Alert variant="info" title="This server runs in mock mode">
          Only the AI Call Sathi Simulator can be connected. To connect real sandbox accounts, the server administrator sets VOXLEAD_INTEGRATION_MODE=sandbox.
        </Alert>
      )}
      {catalog.data.maxEnvironment !== 'mock' && !catalog.data.credentialsEncryptionReady && (
        <Alert variant="warning" title="Secure credential storage is not configured on this server (CREDENTIALS_ENCRYPTION_KEY)." />
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Connected accounts</h2>
        {accounts.data.length === 0 ? (
          <EmptyState icon={Plug} title="Nothing connected yet" description="Start with the AI Call Sathi Simulator to try things out without real calls." />
        ) : (
          accounts.data.map((a) => <AccountPanel key={a.id} orgId={orgId} account={a} provider={providers.find((p) => p.key === a.provider)} canManage={canManage} />)
        )}
      </section>

      {categories.map((cat) => (
        <section key={cat} className="space-y-3">
          <h2 className="text-lg font-semibold">{CATEGORY_LABELS[cat] ?? cat}</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {providers
              .filter((p) => p.category === cat)
              .map((p) => (
                <Card key={p.key} className="flex flex-col">
                  <CardHeader>
                    <CardTitle className="flex items-center justify-between gap-2">
                      {p.name}
                      {p.availability === 'planned' && <Badge variant="secondary">Phase {p.plannedPhase}</Badge>}
                    </CardTitle>
                    <CardDescription>{p.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="mt-auto flex items-center justify-between gap-2">
                    {p.docsUrl ? (
                      <a href={p.docsUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline">
                        Provider docs <ExternalLink className="size-3" aria-hidden />
                      </a>
                    ) : (
                      <span />
                    )}
                    {p.availability === 'available' ? (
                      canManage && (
                        <Button size="sm" onClick={() => setConnecting(p)}>
                          Connect
                        </Button>
                      )
                    ) : (
                      <span className="text-xs text-muted-foreground">Coming soon</span>
                    )}
                  </CardContent>
                </Card>
              ))}
          </div>
        </section>
      ))}
      {connecting && <ConnectDialog orgId={orgId} provider={connecting} catalog={catalog.data} onClose={() => setConnecting(null)} />}
    </div>
    </PublicUrlContext.Provider>
  );
}
