/**
 * Platform settings managed by Superadmins in the admin panel. Stored rows
 * override the matching .env values (integration mode, public API URL and the
 * landing demo-call line); without a row, .env applies. The live config object
 * is updated in place, so every request sees the current values.
 * The Twilio auth token is stored encrypted and never returned.
 */
import { withServiceContext, type Database, type Queryable } from '@voxlead/database';
import type { PlatformSettingsDTO } from '@voxlead/shared-types';
import type { ApiConfig, DemoCallConfig } from '../config.js';
import { decryptCredentials, encryptCredentials, maskSecret, type EncryptedBlob } from '../integrations/crypto.js';

type Row = { key: string; value: Record<string, any>; secret: EncryptedBlob | null; updated_at: string };
type Baseline = { integrationMode: ApiConfig['integrationMode']; publicApiUrl?: string; demoCall: DemoCallConfig };

/** The .env values, captured once per config object before any override. */
const baselines = new WeakMap<ApiConfig, Baseline>();
function baseline(config: ApiConfig): Baseline {
  let b = baselines.get(config);
  if (!b) {
    b = { integrationMode: config.integrationMode, publicApiUrl: config.voice.publicApiUrl, demoCall: { ...config.demoCall, twilio: config.demoCall.twilio && { ...config.demoCall.twilio } } };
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

/** Applies stored settings on top of the .env baseline (in place). Returns warnings. */
export function applySettings(config: ApiConfig, rows: Row[]): string[] {
  const b = baseline(config);
  const by = new Map(rows.map((r) => [r.key, r]));
  const warnings: string[] = [];
  config.integrationMode = (by.get('integration_mode')?.value.mode as ApiConfig['integrationMode']) ?? b.integrationMode;
  config.voice.publicApiUrl = (by.get('public_api_url')?.value.url as string | undefined) ?? b.publicApiUrl;
  const d = demoFromRow(config, by.get('demo_call'));
  if (!d) config.demoCall = b.demoCall;
  else {
    const complete = !!(d.accountSid && d.authToken && d.fromNumber && d.verifyServiceSid);
    const twilio = complete ? { accountSid: d.accountSid!, authToken: d.authToken!, fromNumber: d.fromNumber!, verifyServiceSid: d.verifyServiceSid! } : undefined;
    if (d.mode === 'live' && (!twilio || !config.voice.publicApiUrl)) {
      warnings.push('Demo call is set to live but is incomplete (Twilio details or public API URL missing); using preview mode.');
      config.demoCall = { mode: 'simulated', twilio };
    } else config.demoCall = { mode: d.mode, twilio };
  }
  const t = by.get('demo_testers')?.value;
  config.demoCall = {
    ...config.demoCall,
    testers: t ? { numbers: (t.numbers as string[]) ?? [], ignoreHours: !!t.ignoreHours, skipDailyLimits: !!t.skipDailyLimits } : undefined,
  };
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
          complete: !!(d.accountSid && d.authToken && d.fromNumber && d.verifyServiceSid),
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
