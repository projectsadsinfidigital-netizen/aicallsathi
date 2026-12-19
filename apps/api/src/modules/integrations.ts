import { randomUUID } from 'node:crypto';
import { withServiceContext, type Queryable } from '@voxlead/database';
import type {
  ConnectionTestResultDTO,
  IntegrationCatalogDTO,
  IntegrationEnvironment,
  ProviderAccountDetailDTO,
  ProviderAccountDTO,
} from '@voxlead/shared-types';
import { addPhoneNumberSchema, connectProviderSchema, rotateCredentialsSchema, updateProviderAccountSchema } from '@voxlead/validation';
import { isProduction, type ApiConfig } from '../config.js';
import { decryptCredentials, encryptCredentials, maskSecret } from '../integrations/crypto.js';
import { catalogEntry, getProvider, PROVIDERS, type ProviderAdapter } from '../integrations/providers.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';
import { readCredentials } from '../integrations/credentials.js';
import { exotelStreamUrl } from '../voice/exotel.js';

const B = '/organizations/:orgId/integrations';
type Row = Record<string, any>;
type Ctx = HandlerContext<unknown, unknown>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

/**
 * Environments this server allows (VOXLEAD_INTEGRATION_MODE is the ceiling; never raised
 * automatically). Production never allows the simulator.
 */
export function allowedEnvironments(config: Pick<ApiConfig, 'integrationMode' | 'nodeEnv'>): IntegrationEnvironment[] {
  const mode = config.integrationMode;
  const all: IntegrationEnvironment[] = mode === 'live' ? ['mock', 'sandbox', 'live'] : mode === 'sandbox' ? ['mock', 'sandbox'] : ['mock'];
  return simulatorOff(config) ? all.filter((e) => e !== 'mock') : all;
}

/** Live mode and production servers are real accounts only: no simulator. */
export function simulatorOff(config: Pick<ApiConfig, 'integrationMode' | 'nodeEnv'>): boolean {
  return isProduction(config) || config.integrationMode === 'live';
}

function service<T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) {
  return withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });
}

function toAccount(r: Row): ProviderAccountDTO {
  return {
    id: r.id,
    provider: r.provider,
    providerName: getProvider(r.provider)?.name ?? r.provider,
    category: r.category,
    displayName: r.display_name,
    environment: r.environment,
    accountOwnershipMode: 'customer_owned',
    status: r.status,
    config: r.config ?? {},
    credentialHints: r.credential_hints ?? {},
    credentialsUpdatedAt: iso(r.credentials_updated_at),
    providerDetails: r.provider_details ?? {},
    capabilities: r.capabilities ?? [],
    lastTestedAt: iso(r.last_tested_at),
    lastTestOk: r.last_test_ok,
    lastError: r.last_error,
    phoneNumberCount: Number(r.phone_number_count ?? 0),
    createdAt: iso(r.created_at)!,
    disconnectedAt: iso(r.disconnected_at),
  };
}

const ACCOUNT_SELECT = `select a.*, (select count(*) from public.phone_numbers n where n.provider_account_id = a.id and n.status = 'active')::int as phone_number_count
                          from public.provider_accounts a`;

async function loadDetail(tx: Queryable, orgId: string, id: string): Promise<ProviderAccountDetailDTO> {
  const { rows } = await tx.query<Row>(`${ACCOUNT_SELECT} where a.organization_id = $1 and a.id = $2`, [orgId, id]);
  if (!rows[0]) throw fail(404, 'INTEGRATION_NOT_FOUND');
  const numbers = await tx.query<Row>(`select * from public.phone_numbers where provider_account_id = $1 and status = 'active' order by e164`, [id]);
  const events = await tx.query<Row>(`select * from public.integration_events where provider_account_id = $1 order by created_at desc limit 25`, [id]);
  return {
    ...toAccount(rows[0]),
    phoneNumbers: numbers.rows.map((n) => ({ id: n.id, e164: n.e164, friendlyName: n.friendly_name, voiceEnabled: n.voice_enabled, smsEnabled: n.sms_enabled, source: n.source, syncedAt: iso(n.synced_at), inboundAgentId: n.inbound_agent_id ?? null })),
    events: events.rows.map((e) => ({ id: e.id, eventType: e.event_type, ok: e.ok, message: e.message, createdAt: iso(e.created_at)! })),
  };
}

/** Splits submitted fields into secrets and config, enforcing the provider's field list. */
function validateFields(p: ProviderAdapter, credentials: Record<string, string>, config: Record<string, string>, opts: { requireSecrets: boolean; requireConfig: boolean }) {
  const known = new Set(p.fields.map((f) => f.key));
  for (const k of [...Object.keys(credentials), ...Object.keys(config)]) if (!known.has(k)) throw fail(422, 'UNKNOWN_FIELD', { field: k });
  const secrets: Record<string, string> = {};
  const plain: Record<string, string> = {};
  for (const f of p.fields) {
    // Secrets must never arrive in (stored, visible) config, and vice versa.
    if (f.secret && config[f.key] !== undefined) throw fail(422, 'INVALID_FIELD', { field: f.key });
    if (!f.secret && credentials[f.key] !== undefined) throw fail(422, 'INVALID_FIELD', { field: f.key });
    const v = (f.secret ? credentials[f.key] : config[f.key])?.trim();
    if (!v) {
      if (f.required && (f.secret ? opts.requireSecrets : opts.requireConfig)) throw fail(422, 'MISSING_FIELD', { field: f.key });
      continue;
    }
    if (f.options && !f.options.some((o) => o.value === v)) throw fail(422, 'INVALID_FIELD', { field: f.key });
    if (f.secret) secrets[f.key] = v;
    else plain[f.key] = v;
  }
  if (p.key === 'twilio' && plain.accountSid && !/^AC[0-9a-fA-F]{32}$/.test(plain.accountSid)) throw fail(422, 'INVALID_FIELD', { field: 'accountSid' });
  if (p.key === 'exotel' && plain.appId && !/^\d{1,12}$/.test(plain.appId)) throw fail(422, 'INVALID_FIELD', { field: 'appId' });
  return { secrets, plain };
}

async function storeSecrets(ctx: Ctx, tx: Queryable, orgId: string, accountId: string, secrets: Record<string, string>) {
  const keyring = ctx.deps.config.credentialsKeyring;
  if (!keyring) throw fail(503, 'CREDENTIALS_KEY_NOT_CONFIGURED');
  const blob = encryptCredentials(secrets, keyring, orgId, accountId);
  await tx.query(
    `insert into public.provider_credentials (provider_account_id, organization_id, ciphertext, iv, auth_tag, key_version)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (provider_account_id) do update
       set ciphertext = excluded.ciphertext, iv = excluded.iv, auth_tag = excluded.auth_tag, key_version = excluded.key_version, rotated_at = now()`,
    [accountId, orgId, blob.ciphertext, blob.iv, blob.authTag, blob.keyVersion],
  );
  await tx.query(`update public.provider_accounts set credential_hints = $2::jsonb, credentials_updated_at = now() where id = $1`, [
    accountId,
    JSON.stringify(Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, maskSecret(v)]))),
  ]);
}

async function loadSecrets(ctx: Ctx, tx: Queryable, orgId: string, accountId: string): Promise<Record<string, string>> {
  const { rows } = await tx.query<Row>(`select * from public.provider_credentials where provider_account_id = $1 and organization_id = $2`, [accountId, orgId]);
  if (!rows[0]) return {};
  const keyring = ctx.deps.config.credentialsKeyring;
  if (!keyring) throw fail(503, 'CREDENTIALS_KEY_NOT_CONFIGURED');
  try {
    return decryptCredentials({ ciphertext: rows[0].ciphertext, iv: rows[0].iv, authTag: rows[0].auth_tag, keyVersion: rows[0].key_version }, keyring, orgId, accountId);
  } catch {
    throw fail(500, 'CREDENTIALS_UNREADABLE');
  }
}

async function addEvent(tx: Queryable, orgId: string, accountId: string, eventType: string, ok: boolean, message: string | null, actor: string) {
  await tx.query(`insert into public.integration_events (organization_id, provider_account_id, event_type, ok, message, actor_user_id) values ($1, $2, $3, $4, $5, $6)`, [
    orgId,
    accountId,
    eventType,
    ok,
    message?.slice(0, 500) ?? null,
    actor,
  ]);
}

/** Runs the provider's connection test and records the outcome. */
async function runTest(ctx: Ctx, tx: Queryable, orgId: string, accountId: string): Promise<{ ok: boolean; message: string }> {
  const { rows } = await tx.query<Row>(`select * from public.provider_accounts where id = $1 and organization_id = $2 for update`, [accountId, orgId]);
  const acc = rows[0];
  if (!acc) throw fail(404, 'INTEGRATION_NOT_FOUND');
  if (acc.status === 'disconnected') throw fail(409, 'INTEGRATION_DISCONNECTED');
  if (!allowedEnvironments(ctx.deps.config).includes(acc.environment)) throw fail(403, 'ENVIRONMENT_NOT_ALLOWED');
  const p = getProvider(acc.provider);
  if (!p?.test) throw fail(409, 'PROVIDER_NOT_AVAILABLE');
  const secrets = acc.environment === 'mock' ? {} : await loadSecrets(ctx, tx, orgId, accountId);
  const result = await p.test({ credentials: secrets, config: acc.config ?? {}, environment: acc.environment }, ctx.deps.providerFetch ?? fetch);

  await tx.query(
    `update public.provider_accounts
        set status = $2, last_tested_at = now(), last_test_ok = $3, last_error = $4,
            provider_details = case when $3 then $5::jsonb else provider_details end, capabilities = $6
      where id = $1`,
    [accountId, result.ok ? 'connected' : 'error', result.ok, result.ok ? null : result.message, JSON.stringify(result.details ?? {}), p.capabilities],
  );
  if (result.ok && result.numbers) {
    for (const n of result.numbers) {
      await tx.query(
        `insert into public.phone_numbers (organization_id, provider_account_id, e164, friendly_name, voice_enabled, sms_enabled, source, provider_ref, synced_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now())
         on conflict (provider_account_id, e164) where status = 'active'
         do update set friendly_name = excluded.friendly_name, voice_enabled = excluded.voice_enabled, sms_enabled = excluded.sms_enabled, synced_at = now()`,
        [orgId, accountId, n.e164, n.friendlyName, n.voiceEnabled, n.smsEnabled, acc.environment === 'mock' ? 'mock' : 'synced', n.providerRef],
      );
    }
  }
  await addEvent(tx, orgId, accountId, result.ok ? 'test_passed' : 'test_failed', result.ok, result.message, ctx.userId);
  return result;
}

const MANAGE = { permission: 'integrations.manage', requireActiveOrg: true } as const;
/** Plan features required to connect these providers. */
const PROVIDER_FEATURES: Record<string, string> = { whatsapp_cloud: 'whatsapp_integration', meta_lead_ads: 'meta_integration', google_ads_leads: 'google_integration' };

export const integrationRoutes = [
  defineRoute({
    method: 'get',
    path: `${B}/catalog`,
    summary: 'Providers you can connect (your own accounts)',
    tag: 'Integrations',
    permission: 'integrations.read',
    responses: { 200: 'IntegrationCatalogDTO' },
    handler: async ({ deps }) => ({
      data: {
        // Live mode / production hide the simulator (and providers that only exist as a simulator).
        providers: simulatorOff(deps.config)
          ? PROVIDERS.map(catalogEntry)
              .map((p) => ({ ...p, environments: p.environments.filter((e) => e !== 'mock') }))
              .filter((p) => p.environments.length > 0)
          : PROVIDERS.map(catalogEntry),
        maxEnvironment: deps.config.integrationMode,
        credentialsEncryptionReady: !!deps.config.credentialsKeyring,
        publicApiUrl: deps.config.voice.publicApiUrl ?? null,
      } satisfies IntegrationCatalogDTO,
    }),
  }),
  defineRoute({
    method: 'get',
    path: B,
    summary: 'Connected provider accounts',
    tag: 'Integrations',
    permission: 'integrations.read',
    responses: { 200: 'ProviderAccountDTO[]' },
    handler: async ({ asUser, org }) => {
      const { rows } = await asUser((tx) => tx.query<Row>(`${ACCOUNT_SELECT} where a.organization_id = $1 order by (a.status = 'disconnected'), a.created_at desc`, [org.id]));
      return { data: rows.map(toAccount) };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/:accountId`,
    summary: 'Account with numbers and recent events (never credentials)',
    tag: 'Integrations',
    permission: 'integrations.read',
    responses: { 200: 'ProviderAccountDetailDTO' },
    handler: async ({ asUser, org, params }) => ({ data: await asUser((tx) => loadDetail(tx, org.id, params.accountId!)) }),
  }),
  defineRoute({
    method: 'get',
    path: `${B}/:accountId/voice-stream`,
    summary: 'Exotel: the Voicebot stream URL to paste into your call flow (AI voice in real time)',
    tag: 'Integrations',
    ...MANAGE,
    responses: { 200: '{ url }', 404: 'Not an Exotel account' },
    handler: async (ctx) => {
      const url = await service(ctx, async (tx) => {
        const acc = (await tx.query<Row>(`select id from public.provider_accounts where id = $1 and organization_id = $2 and provider = 'exotel'`, [ctx.params.accountId, ctx.org.id])).rows[0];
        if (!acc) throw fail(404, 'INTEGRATION_NOT_FOUND');
        const base = ctx.deps.config.voice.publicApiUrl;
        if (!base) return null;
        const creds = await readCredentials(tx, ctx.deps.config.credentialsKeyring, ctx.org.id, acc.id).catch(() => ({}) as Record<string, string>);
        return creds.apiToken ? exotelStreamUrl(base, acc.id, creds.apiToken) : null;
      });
      return { data: { url } };
    },
  }),
  defineRoute({
    method: 'post',
    path: B,
    summary: 'Connect your own provider account (credentials are encrypted; a connection test runs)',
    tag: 'Integrations',
    ...MANAGE,
    sensitive: true,
    body: connectProviderSchema,
    responses: { 201: 'ConnectionTestResultDTO', 403: 'Environment not allowed', 409: 'Already connected', 503: 'Encryption key missing' },
    handler: async (ctx) => {
      const { org, body, deps } = ctx;
      const p = getProvider(body.provider);
      if (!p || p.availability !== 'available') throw fail(404, 'PROVIDER_NOT_AVAILABLE');
      if (!p.environments.includes(body.environment)) throw fail(422, 'ENVIRONMENT_NOT_SUPPORTED');
      if (!allowedEnvironments(deps.config).includes(body.environment)) throw fail(403, 'ENVIRONMENT_NOT_ALLOWED', { maxEnvironment: deps.config.integrationMode });
      if (body.environment === 'live' && !body.confirmLive) throw fail(422, 'LIVE_CONFIRMATION_REQUIRED');
      const { secrets, plain } = validateFields(p, body.credentials, body.config, { requireSecrets: true, requireConfig: true });
      const id = randomUUID();
      const result = await service(ctx, async (tx) => {
        const feature = PROVIDER_FEATURES[p.key];
        if (feature) {
          const ent = (await tx.query<{ e: any }>(`select app.organization_entitlements($1) as e`, [org.id])).rows[0]!.e;
          if (!ent.hasAccess || !ent.features[feature]) throw fail(403, 'FEATURE_NOT_IN_PLAN', { feature });
        }
        const exists = await tx.query(`select 1 from public.provider_accounts where organization_id = $1 and provider = $2 and environment = $3 and status <> 'disconnected'`, [org.id, p.key, body.environment]);
        if (exists.rows[0]) throw fail(409, 'INTEGRATION_EXISTS');
        await tx.query(
          `insert into public.provider_accounts (id, organization_id, provider, category, display_name, environment, config, created_by)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
          [id, org.id, p.key, p.category, body.displayName ?? `${p.name}${body.environment === 'mock' ? '' : ` (${body.environment})`}`, body.environment, JSON.stringify(plain), ctx.userId],
        );
        if (Object.keys(secrets).length) await storeSecrets(ctx, tx, org.id, id, secrets);
        await addEvent(tx, org.id, id, 'connected', true, `Connected in ${body.environment} environment`, ctx.userId);
        const test = await runTest(ctx, tx, org.id, id);
        return { ...test, account: await loadDetail(tx, org.id, id) };
      });
      return { status: 201, data: result satisfies ConnectionTestResultDTO };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:accountId/test`,
    summary: 'Run the connection test again (also syncs numbers where supported)',
    tag: 'Integrations',
    ...MANAGE,
    sensitive: true,
    responses: { 200: 'ConnectionTestResultDTO' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const test = await runTest(ctx, tx, ctx.org.id, ctx.params.accountId!);
        return { ...test, account: await loadDetail(tx, ctx.org.id, ctx.params.accountId!) };
      }),
    }),
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/:accountId`,
    summary: 'Rename or change non-secret settings',
    tag: 'Integrations',
    ...MANAGE,
    body: updateProviderAccountSchema,
    responses: { 200: 'ProviderAccountDetailDTO' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const current = await loadDetail(tx, ctx.org.id, ctx.params.accountId!);
        const p = getProvider(current.provider)!;
        const config = ctx.body.config ? validateFields(p, {}, { ...current.config, ...ctx.body.config }, { requireSecrets: false, requireConfig: true }).plain : current.config;
        await tx.query(`update public.provider_accounts set display_name = coalesce($2, display_name), config = $3::jsonb where id = $1`, [current.id, ctx.body.displayName ?? null, JSON.stringify(config)]);
        if (ctx.body.config) await addEvent(tx, ctx.org.id, current.id, 'config_updated', true, 'Settings updated', ctx.userId);
        return loadDetail(tx, ctx.org.id, current.id);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:accountId/rotate`,
    summary: 'Replace the credentials (all secret fields), then re-test',
    tag: 'Integrations',
    ...MANAGE,
    sensitive: true,
    body: rotateCredentialsSchema,
    responses: { 200: 'ConnectionTestResultDTO' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const current = await loadDetail(tx, ctx.org.id, ctx.params.accountId!);
        if (current.status === 'disconnected') throw fail(409, 'INTEGRATION_DISCONNECTED');
        const p = getProvider(current.provider)!;
        const { secrets } = validateFields(p, ctx.body.credentials, {}, { requireSecrets: true, requireConfig: false });
        if (!Object.keys(secrets).length) throw fail(422, 'NOTHING_TO_ROTATE');
        await storeSecrets(ctx, tx, ctx.org.id, current.id, secrets);
        await addEvent(tx, ctx.org.id, current.id, 'rotated', true, 'Credentials replaced', ctx.userId);
        const test = await runTest(ctx, tx, ctx.org.id, current.id);
        return { ...test, account: await loadDetail(tx, ctx.org.id, current.id) };
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:accountId/disconnect`,
    summary: 'Disconnect: credentials are permanently deleted; history is kept',
    tag: 'Integrations',
    ...MANAGE,
    responses: { 200: 'ProviderAccountDetailDTO' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const current = await loadDetail(tx, ctx.org.id, ctx.params.accountId!);
        await tx.query(`delete from public.provider_credentials where provider_account_id = $1`, [current.id]);
        await tx.query(`update public.phone_numbers set status = 'removed' where provider_account_id = $1 and status = 'active'`, [current.id]);
        await tx.query(
          `update public.provider_accounts set status = 'disconnected', disconnected_at = now(), credential_hints = '{}'::jsonb, last_error = null where id = $1`,
          [current.id],
        );
        await addEvent(tx, ctx.org.id, current.id, 'disconnected', true, 'Disconnected; stored credentials deleted', ctx.userId);
        return loadDetail(tx, ctx.org.id, current.id);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:accountId/reconnect`,
    summary: 'Reconnect a disconnected account with fresh credentials',
    tag: 'Integrations',
    ...MANAGE,
    sensitive: true,
    body: rotateCredentialsSchema,
    responses: { 200: 'ConnectionTestResultDTO', 409: 'Another active account exists' },
    handler: async (ctx) => ({
      data: await service(ctx, async (tx) => {
        const current = await loadDetail(tx, ctx.org.id, ctx.params.accountId!);
        if (current.status !== 'disconnected') throw fail(409, 'INTEGRATION_NOT_DISCONNECTED');
        if (!allowedEnvironments(ctx.deps.config).includes(current.environment)) throw fail(403, 'ENVIRONMENT_NOT_ALLOWED');
        const other = await tx.query(`select 1 from public.provider_accounts where organization_id = $1 and provider = $2 and environment = $3 and status <> 'disconnected'`, [
          ctx.org.id,
          current.provider,
          current.environment,
        ]);
        if (other.rows[0]) throw fail(409, 'INTEGRATION_EXISTS');
        const p = getProvider(current.provider)!;
        const { secrets } = validateFields(p, ctx.body.credentials, {}, { requireSecrets: current.environment !== 'mock', requireConfig: false });
        await tx.query(`update public.provider_accounts set status = 'pending', disconnected_at = null where id = $1`, [current.id]);
        if (Object.keys(secrets).length) await storeSecrets(ctx, tx, ctx.org.id, current.id, secrets);
        await addEvent(tx, ctx.org.id, current.id, 'reconnected', true, 'Reconnected', ctx.userId);
        const test = await runTest(ctx, tx, ctx.org.id, current.id);
        return { ...test, account: await loadDetail(tx, ctx.org.id, current.id) };
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:accountId/numbers`,
    summary: 'Add a phone number you own on this provider (for providers without number sync)',
    tag: 'Integrations',
    ...MANAGE,
    body: addPhoneNumberSchema,
    responses: { 201: 'ProviderAccountDetailDTO', 409: 'Already added' },
    handler: async (ctx) => ({
      status: 201,
      data: await service(ctx, async (tx) => {
        const current = await loadDetail(tx, ctx.org.id, ctx.params.accountId!);
        if (current.status === 'disconnected') throw fail(409, 'INTEGRATION_DISCONNECTED');
        if (!current.capabilities.includes('phone_numbers') && !getProvider(current.provider)?.capabilities.includes('phone_numbers')) throw fail(422, 'NUMBERS_NOT_SUPPORTED');
        if (current.phoneNumbers.some((n) => n.e164 === ctx.body.e164)) throw fail(409, 'ALREADY_EXISTS');
        await tx.query(
          `insert into public.phone_numbers (organization_id, provider_account_id, e164, friendly_name, voice_enabled, sms_enabled, source) values ($1, $2, $3, $4, $5, $6, 'manual')`,
          [ctx.org.id, current.id, ctx.body.e164, ctx.body.friendlyName ?? null, ctx.body.voiceEnabled, ctx.body.smsEnabled],
        );
        await addEvent(tx, ctx.org.id, current.id, 'number_added', true, `Added ${ctx.body.e164}`, ctx.userId);
        return loadDetail(tx, ctx.org.id, current.id);
      }),
    }),
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/:accountId/numbers/:numberId`,
    summary: 'Remove a phone number from AI Call Sathi (does not release it at the provider)',
    tag: 'Integrations',
    ...MANAGE,
    responses: { 204: 'Removed' },
    handler: async (ctx) => {
      await service(ctx, async (tx) => {
        const { rows } = await tx.query<{ e164: string }>(
          `update public.phone_numbers set status = 'removed' where id = $1 and provider_account_id = $2 and organization_id = $3 and status = 'active' returning e164`,
          [ctx.params.numberId, ctx.params.accountId, ctx.org.id],
        );
        if (!rows[0]) throw fail(404, 'NOT_FOUND');
        await addEvent(tx, ctx.org.id, ctx.params.accountId!, 'number_removed', true, `Removed ${rows[0].e164}`, ctx.userId);
      });
    },
  }),
];
