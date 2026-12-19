/**
 * Platform settings managed by Superadmins in the admin panel. Stored rows
 * override the matching .env values (integration mode, public API URL and the
 * landing demo-call line, OTP sender, subscription billing keys); without a row, .env applies. The live config object
 * is updated in place, so every request sees the current values.
 * The Twilio auth token is stored encrypted and never returned.
 */
import { withServiceContext, type Database, type Queryable } from '@voxlead/database';
import { SARVAM_DEFAULT_SPEAKER, type PlatformSettingsDTO } from '@voxlead/shared-types';
import { createProviderRegistry, type ProviderRegistry } from '../billing/providers/index.js';
import { isProduction, type ApiConfig, type BillingConfig, type DemoCallConfig } from '../config.js';
import { decryptCredentials, encryptCredentials, maskSecret, type EncryptedBlob } from '../integrations/crypto.js';

type Row = { key: string; value: Record<string, any>; secret: EncryptedBlob | null; updated_at: string };
type Baseline = { integrationMode: ApiConfig['integrationMode']; publicApiUrl?: string; demoCall: DemoCallConfig; sarvam?: ApiConfig['sarvam']; otpSms?: ApiConfig['otpSms']; billing: BillingConfig };

/** The .env values, captured once per config object before any override. */
const baselines = new WeakMap<ApiConfig, Baseline>();
function baseline(config: ApiConfig): Baseline {
  let b = baselines.get(config);
  if (!b) {
    b = { integrationMode: config.integrationMode, publicApiUrl: config.voice.publicApiUrl, demoCall: { ...config.demoCall, twilio: config.demoCall.twilio && { ...config.demoCall.twilio } }, sarvam: config.sarvam && { ...config.sarvam }, otpSms: config.otpSms && { ...config.otpSms }, billing: structuredClone(config.billing) };
    baselines.set(config, b);
  }
  return b;
}

// Encryption context for platform secrets (bound into the AES-GCM AAD).
const AAD_ORG = 'voxlead-platform';
const AAD_KEY = 'demo-call';

/** What the admin row holds for the demo line, with the token decrypted when possible. */
function demoFromRow(config: ApiConfig, row: Row | undefined) {
  if (!row) return null;
  let authToken: string | undefined;
  if (row.secret && config.credentialsKeyring) {
    try {
      authToken = decryptCredentials(row.secret, config.credentialsKeyring, AAD_ORG, AAD_KEY).authToken;
    } catch {
      authToken = undefined;
    }
  }
  return { mode: row.value.mode as 'simulated' | 'live', accountSid: row.value.accountSid as string | undefined, fromNumber: row.value.fromNumber as string | undefined, verifyServiceSid: row.value.verifyServiceSid as string | undefined, authToken };
}

const AAD_VOICE = 'demo-voice';

/** The admin row for the demo voice, with the Sarvam key decrypted when possible. */
function voiceFromRow(config: ApiConfig, row: Row | undefined) {
  if (!row) return null;
  let apiKey: string | undefined;
  if (row.secret && config.credentialsKeyring) {
    try {
      apiKey = decryptCredentials(row.secret, config.credentialsKeyring, AAD_ORG, AAD_VOICE).apiKey;
    } catch {
      apiKey = undefined;
    }
  }
  return { enabled: !!row.value.enabled, speaker: (row.value.speaker as string | undefined) ?? SARVAM_DEFAULT_SPEAKER, apiKey, hasSecret: !!row.secret };
}

export function encryptVoiceKey(config: ApiConfig, apiKey: string): EncryptedBlob {
  if (!config.credentialsKeyring) throw new Error('no keyring');
  return encryptCredentials({ apiKey }, config.credentialsKeyring, AAD_ORG, AAD_VOICE);
}

/** The Sarvam key to use now: admin row first, then .env. */
export function currentVoiceKey(config: ApiConfig, rows: Row[]): string | undefined {
  return voiceFromRow(config, rows.find((r) => r.key === 'demo_voice'))?.apiKey ?? baseline(config).sarvam?.apiKey;
}

const AAD_OTP = 'otp-sms';

/** The admin row for OTP SMS (MSG91), with the auth key decrypted when possible. */
function otpFromRow(config: ApiConfig, row: Row | undefined) {
  if (!row) return null;
  let authKey: string | undefined;
  if (row.secret && config.credentialsKeyring) {
    try {
      authKey = decryptCredentials(row.secret, config.credentialsKeyring, AAD_ORG, AAD_OTP).authKey;
    } catch {
      authKey = undefined;
    }
  }
  return { enabled: !!row.value.enabled, templateId: row.value.templateId as string | undefined, authKey, hasSecret: !!row.secret };
}

export function encryptOtpKey(config: ApiConfig, authKey: string): EncryptedBlob {
  if (!config.credentialsKeyring) throw new Error('no keyring');
  return encryptCredentials({ authKey }, config.credentialsKeyring, AAD_ORG, AAD_OTP);
}

/** MSG91 credentials saved in the admin panel (used by the test and on/off checks). */
export function currentOtpCreds(config: ApiConfig, rows: Row[]) {
  const o = otpFromRow(config, rows.find((r) => r.key === 'otp_sms'));
  return { authKey: o?.authKey, templateId: o?.templateId };
}

// ------------------------------------------------------------------ subscription billing (Razorpay / Stripe)
const AAD_BILLING = 'billing';
export type BillingSecrets = { razorpayKeySecret?: string; razorpayWebhookSecret?: string; stripeSecretKey?: string; stripeWebhookSecret?: string };
type BillingMode = BillingConfig['mode'];

/** The admin row for billing, with the secrets decrypted when possible. */
function billingFromRow(config: ApiConfig, row: Row | undefined) {
  if (!row) return null;
  let secrets: BillingSecrets = {};
  let unreadable = false;
  if (row.secret) {
    try {
      secrets = config.credentialsKeyring ? (decryptCredentials(row.secret, config.credentialsKeyring, AAD_ORG, AAD_BILLING) as BillingSecrets) : {};
      unreadable = !config.credentialsKeyring;
    } catch {
      unreadable = true;
    }
  }
  return { mode: row.value.mode as BillingMode | undefined, razorpayKeyId: row.value.razorpayKeyId as string | undefined, secrets, unreadable };
}

export function encryptBillingSecrets(config: ApiConfig, secrets: BillingSecrets): EncryptedBlob {
  if (!config.credentialsKeyring) throw new Error('no keyring');
  return encryptCredentials(secrets, config.credentialsKeyring, AAD_ORG, AAD_BILLING);
}

/** What is saved in the admin panel for billing (secrets decrypted; for merging partial updates). */
export function currentBillingRow(config: ApiConfig, rows: Row[]) {
  return billingFromRow(config, rows.find((r) => r.key === 'billing'));
}

/** Key prefixes that must match the billing mode, so test keys never run live (and vice versa). */
export const billingKeyPrefix = (mode: BillingMode) => ({ razorpay: mode === 'live' ? 'rzp_live_' : 'rzp_test_', stripe: mode === 'live' ? 'sk_live_' : 'sk_test_' });

/** Billing config from the admin row on top of .env: per provider, complete admin keys win. */
function resolveBilling(config: ApiConfig, b: Baseline, row: ReturnType<typeof billingFromRow>, warnings: string[]): BillingConfig {
  if (!row) return structuredClone(b.billing);
  let mode = row.mode ?? b.billing.mode;
  if (mode === 'mock' && isProduction(config)) {
    warnings.push('Billing mode "mock" is stored but not allowed in production; using the .env value.');
    mode = b.billing.mode;
  }
  const next: BillingConfig = { ...b.billing, mode, razorpay: undefined, stripe: undefined };
  if (mode === 'mock') return next;
  const pre = billingKeyPrefix(mode);
  const s = row.secrets;
  const rzp = row.razorpayKeyId && s.razorpayKeySecret && s.razorpayWebhookSecret ? { keyId: row.razorpayKeyId, keySecret: s.razorpayKeySecret, webhookSecret: s.razorpayWebhookSecret } : b.billing.razorpay;
  if (rzp) {
    if (rzp.keyId.startsWith(pre.razorpay)) next.razorpay = rzp;
    else warnings.push(`Razorpay key id does not start with "${pre.razorpay}" for billing mode ${mode}; Razorpay is unavailable.`);
  }
  const stripe = s.stripeSecretKey && s.stripeWebhookSecret ? { secretKey: s.stripeSecretKey, webhookSecret: s.stripeWebhookSecret } : b.billing.stripe;
  if (stripe) {
    if (stripe.secretKey.startsWith(pre.stripe)) next.stripe = stripe;
    else warnings.push(`Stripe secret key does not start with "${pre.stripe}" for billing mode ${mode}; Stripe is unavailable.`);
  }
  if (row.unreadable) warnings.push('Stored billing secrets cannot be decrypted (encryption key changed?); using .env keys where available.');
  return next;
}

/** Payment-provider registries built from config (app.ts); rebuilt in place when billing settings change. */
const registries = new WeakMap<ApiConfig, ProviderRegistry>();
export function attachBillingRegistry(config: ApiConfig, registry: ProviderRegistry) {
  registries.set(config, registry);
}
function syncRegistry(config: ApiConfig) {
  const reg = registries.get(config);
  if (!reg) return;
  for (const k of Object.keys(reg)) delete reg[k as keyof ProviderRegistry];
  Object.assign(reg, createProviderRegistry(config.billing));
}

/** Applies stored settings on top of the .env baseline (in place). Returns warnings. */
export function applySettings(config: ApiConfig, rows: Row[]): string[] {
  const b = baseline(config);
  const by = new Map(rows.map((r) => [r.key, r]));
  const warnings: string[] = [];
  const billing = resolveBilling(config, b, billingFromRow(config, by.get('billing')), warnings);
  if (JSON.stringify(billing) !== JSON.stringify(config.billing)) {
    config.billing = billing;
    syncRegistry(config);
  }
  // OTP sender first: with MSG91 on, the demo line does not need a Twilio Verify service.
  const o = otpFromRow(config, by.get('otp_sms'));
  if (!o) config.otpSms = b.otpSms;
  else {
    if (o.enabled && !(o.authKey && o.templateId)) warnings.push('MSG91 OTP is on but the auth key or template ID is missing or unreadable; using Twilio Verify.');
    config.otpSms = o.enabled && o.authKey && o.templateId ? { provider: 'msg91', authKey: o.authKey, templateId: o.templateId } : undefined;
  }
  let mode = (by.get('integration_mode')?.value.mode as ApiConfig['integrationMode']) ?? b.integrationMode;
  if (mode === 'mock' && isProduction(config)) {
    warnings.push('Integration mode "mock" is stored but not allowed in production; using the .env value.');
    mode = b.integrationMode;
  }
  config.integrationMode = mode;
  config.voice.publicApiUrl = (by.get('public_api_url')?.value.url as string | undefined) ?? b.publicApiUrl;
  const d = demoFromRow(config, by.get('demo_call'));
  if (!d) config.demoCall = b.demoCall;
  else {
    const complete = !!(d.accountSid && d.authToken && d.fromNumber && (d.verifyServiceSid || config.otpSms));
    const twilio = complete ? { accountSid: d.accountSid!, authToken: d.authToken!, fromNumber: d.fromNumber!, verifyServiceSid: d.verifyServiceSid } : undefined;
    if (d.mode === 'live' && (!twilio || !config.voice.publicApiUrl)) {
      warnings.push('Demo call is set to live but is incomplete (Twilio details, an SMS code sender or the public API URL missing); using preview mode.');
      config.demoCall = { mode: 'simulated', twilio };
    } else config.demoCall = { mode: d.mode, twilio };
  }
  const t = by.get('demo_testers')?.value;
  config.demoCall = {
    ...config.demoCall,
    testers: t ? { numbers: (t.numbers as string[]) ?? [], ignoreHours: !!t.ignoreHours, skipDailyLimits: !!t.skipDailyLimits } : undefined,
  };
  const v = voiceFromRow(config, by.get('demo_voice'));
  if (!v) config.sarvam = b.sarvam;
  else {
    // A row without its own key reuses the .env key.
    const apiKey = v.apiKey ?? b.sarvam?.apiKey;
    if (v.enabled && !apiKey) warnings.push('Demo voice (Sarvam) is on but has no usable API key; using Twilio voices.');
    config.sarvam = v.enabled && apiKey ? { apiKey, speaker: v.speaker } : undefined;
  }
  return warnings;
}

export async function readRows(tx: Queryable): Promise<Row[]> {
  return (await tx.query<Row>(`select key, value, secret, updated_at from public.platform_settings`)).rows;
}

/** Loads the stored settings into the running config (startup and periodic refresh). */
export async function loadPlatformSettings(db: Database, config: ApiConfig): Promise<string[]> {
  const rows = await withServiceContext(db, { requestId: 'platform-settings' }, readRows);
  return applySettings(config, rows);
}

export function encryptToken(config: ApiConfig, authToken: string): EncryptedBlob {
  if (!config.credentialsKeyring) throw new Error('no keyring');
  return encryptCredentials({ authToken }, config.credentialsKeyring, AAD_ORG, AAD_KEY);
}

/** Safe view for the admin panel: no secrets, only the token's last 4 characters. */
export function settingsView(config: ApiConfig, rows: Row[]): PlatformSettingsDTO {
  const b = baseline(config);
  const by = new Map(rows.map((r) => [r.key, r]));
  const d = demoFromRow(config, by.get('demo_call'));
  const tokenHint = d ? (d.authToken ? maskSecret(d.authToken) : by.get('demo_call')?.secret ? '•••• (cannot decrypt)' : null) : b.demoCall.twilio ? maskSecret(b.demoCall.twilio.authToken) : null;
  const latest = rows.map((r) => r.updated_at).sort().at(-1);
  return {
    production: isProduction(config),
    encryptionReady: !!config.credentialsKeyring,
    integrationMode: { value: config.integrationMode, source: by.has('integration_mode') ? 'admin' : 'env', envDefault: b.integrationMode },
    publicApiUrl: { value: config.voice.publicApiUrl ?? null, source: by.has('public_api_url') ? 'admin' : 'env', envDefault: b.publicApiUrl ?? null },
    demoCall: d
      ? {
          mode: config.demoCall.mode,
          source: 'admin',
          accountSid: d.accountSid ?? null,
          authTokenHint: tokenHint,
          fromNumber: d.fromNumber ?? null,
          verifyServiceSid: d.verifyServiceSid ?? null,
          complete: !!(d.accountSid && d.authToken && d.fromNumber && (d.verifyServiceSid || config.otpSms)),
        }
      : {
          mode: config.demoCall.mode,
          source: 'env',
          accountSid: b.demoCall.twilio?.accountSid ?? null,
          authTokenHint: tokenHint,
          fromNumber: b.demoCall.twilio?.fromNumber ?? null,
          verifyServiceSid: b.demoCall.twilio?.verifyServiceSid ?? null,
          complete: !!b.demoCall.twilio,
        },
    demoTesters: (() => {
      const t = by.get('demo_testers')?.value;
      return { numbers: (t?.numbers as string[]) ?? [], ignoreHours: !!t?.ignoreHours, skipDailyLimits: !!t?.skipDailyLimits };
    })(),
    demoVoice: (() => {
      const v = voiceFromRow(config, by.get('demo_voice'));
      const key = v?.apiKey ?? b.sarvam?.apiKey;
      const hint = key ? maskSecret(key) : v?.hasSecret ? '•••• (cannot decrypt)' : null;
      return {
        enabled: !!config.sarvam,
        source: v ? ('admin' as const) : ('env' as const),
        apiKeyHint: hint,
        speaker: v?.speaker ?? b.sarvam?.speaker ?? SARVAM_DEFAULT_SPEAKER,
      };
    })(),
    otpSms: (() => {
      const o = otpFromRow(config, by.get('otp_sms'));
      return {
        provider: config.otpSms ? ('msg91' as const) : ('twilio' as const),
        source: o ? ('admin' as const) : ('env' as const),
        enabled: !!o?.enabled,
        authKeyHint: o?.authKey ? maskSecret(o.authKey) : o?.hasSecret ? '•••• (cannot decrypt)' : null,
        templateId: o?.templateId ?? null,
      };
    })(),
    billing: (() => {
      const r = billingFromRow(config, by.get('billing'));
      const hint = (v?: string) => (v ? maskSecret(v) : null);
      const base = config.voice.publicApiUrl;
      const cur = config.billing;
      // Shows what is saved here, or what .env provides when nothing is saved for that provider.
      const rzpAdmin = !!(r?.razorpayKeyId || r?.secrets.razorpayKeySecret);
      const stripeAdmin = !!r?.secrets.stripeSecretKey;
      const rzpEnv = b.billing.razorpay;
      const stripeEnv = b.billing.stripe;
      return {
        mode: cur.mode,
        source: r?.mode ? ('admin' as const) : ('env' as const),
        envDefault: b.billing.mode,
        razorpay: {
          source: rzpAdmin ? ('admin' as const) : ('env' as const),
          keyId: (rzpAdmin ? r?.razorpayKeyId : rzpEnv?.keyId) ?? null,
          keySecretHint: hint(rzpAdmin ? r?.secrets.razorpayKeySecret : rzpEnv?.keySecret),
          webhookSecretHint: hint(rzpAdmin ? r?.secrets.razorpayWebhookSecret : rzpEnv?.webhookSecret),
          active: !!cur.razorpay,
          webhookUrl: base ? `${base}/api/v1/webhooks/razorpay` : null,
        },
        stripe: {
          source: stripeAdmin ? ('admin' as const) : ('env' as const),
          secretKeyHint: hint(stripeAdmin ? r?.secrets.stripeSecretKey : stripeEnv?.secretKey),
          webhookSecretHint: hint(stripeAdmin ? r?.secrets.stripeWebhookSecret : stripeEnv?.webhookSecret),
          active: !!cur.stripe,
          webhookUrl: base ? `${base}/api/v1/webhooks/stripe` : null,
        },
      };
    })(),
    updatedAt: latest ? new Date(latest).toISOString() : null,
  };
}

/** Current demo-line credentials (admin row first, then .env) for the connection test. */
export function currentDemoCreds(config: ApiConfig, rows: Row[]) {
  const d = demoFromRow(config, rows.find((r) => r.key === 'demo_call'));
  if (d) return { accountSid: d.accountSid, authToken: d.authToken, fromNumber: d.fromNumber, verifyServiceSid: d.verifyServiceSid };
  const t = baseline(config).demoCall.twilio;
  return { accountSid: t?.accountSid, authToken: t?.authToken, fromNumber: t?.fromNumber, verifyServiceSid: t?.verifyServiceSid };
}

export { baseline as envBaseline };
