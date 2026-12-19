/**
 * Superadmin → Platform settings: integration environment, public API URL and the
 * landing demo-call line (VoxLead's own Twilio), its voice (Sarvam) and the SMS code
 * sender (MSG91 or Twilio Verify) and subscription billing keys. Changes apply immediately, are
 * audit-logged, and secrets are write-only (stored encrypted, never returned).
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { DemoCallTestResultDTO, DemoVoiceTestResultDTO, OtpTestResultDTO, PlatformSettingsDTO } from '@voxlead/shared-types';
import { billingSettingSchema, demoCallSettingSchema, demoTestersSettingSchema, demoVoiceSettingSchema, demoVoiceTestSchema, integrationModeSettingSchema, otpSmsSettingSchema, otpTestSchema, publicUrlSettingSchema } from '@voxlead/validation';
import { isProduction } from '../config.js';
import { msg91SendOtp } from '../demo-call/msg91.js';
import { sarvamSpeak } from '../demo-call/sarvam.js';
import { DEMO_LIMITS, demoLines } from '../demo-call/service.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';
import { applySettings, billingKeyPrefix, currentBillingRow, currentDemoCreds, currentOtpCreds, currentVoiceKey, encryptBillingSecrets, encryptOtpKey, encryptToken, encryptVoiceKey, readRows, settingsView, type BillingSecrets } from '../platform/settings.js';

type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const TAG = 'Superadmin: platform settings';
const B = '/admin/settings';

const svc = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) =>
  withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn, { actorUserId: ctx.userId });
const audit = (tx: Queryable, key: string, meta: object) =>
  tx.query(`select app.write_audit_log(null, 'platform.settings_updated', 'platform_setting', null, $1::jsonb)`, [JSON.stringify({ key, ...meta })]);

/** Saves (or clears) one setting, re-applies all settings and returns the admin view. */
async function save(ctx: Ctx, key: string, value: object | null, meta: object, secret?: object | null): Promise<PlatformSettingsDTO> {
  const rows = await svc(ctx, async (tx) => {
    if (value === null) await tx.query(`delete from public.platform_settings where key = $1`, [key]);
    else
      await tx.query(
        `insert into public.platform_settings (key, value, secret, updated_by, updated_at) values ($1, $2::jsonb, $3::jsonb, $4, now())
         on conflict (key) do update set value = excluded.value, secret = case when $5 then excluded.secret else platform_settings.secret end,
                                         updated_by = excluded.updated_by, updated_at = now()`,
        [key, JSON.stringify(value), secret ? JSON.stringify(secret) : null, ctx.userId, secret !== undefined],
      );
    await audit(tx, key, meta);
    return readRows(tx);
  });
  for (const w of applySettings(ctx.deps.config, rows)) ctx.deps.logger.warn(w);
  return settingsView(ctx.deps.config, rows);
}

async function twilioGet(fetchImpl: typeof fetch, url: string, sid: string, token: string) {
  try {
    const res = await fetchImpl(url, { headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` }, signal: AbortSignal.timeout(10_000) });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return res.ok ? { ok: true as const, json } : { ok: false as const, error: String(json.message ?? `HTTP ${res.status}`).slice(0, 200) };
  } catch {
    return { ok: false as const, error: 'Twilio could not be reached.' };
  }
}

export const adminSettingsRoutes = [
  defineRoute({
    method: 'get',
    path: B,
    summary: 'Platform settings (secrets are never returned)',
    tag: TAG,
    superadmin: true,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => {
      const rows = await svc(ctx, readRows);
      return { data: settingsView(ctx.deps.config, rows) };
    },
  }),
  defineRoute({
    method: 'put',
    path: `${B}/integration-mode`,
    summary: 'Most "real" environment customer integrations may use (null = use .env). Live needs confirm = "LIVE".',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: integrationModeSettingSchema,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => {
      if (ctx.body.mode === 'mock' && isProduction(ctx.deps.config)) throw fail(422, 'SIMULATOR_NOT_ALLOWED_IN_PRODUCTION');
      return { data: await save(ctx, 'integration_mode', ctx.body.mode ? { mode: ctx.body.mode } : null, { mode: ctx.body.mode ?? 'env' }) };
    },
  }),
  defineRoute({
    method: 'put',
    path: `${B}/public-url`,
    summary: 'HTTPS address providers call back (null = use .env)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: publicUrlSettingSchema,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => ({ data: await save(ctx, 'public_api_url', ctx.body.url ? { url: ctx.body.url } : null, { url: ctx.body.url ?? 'env' }) }),
  }),
  defineRoute({
    method: 'put',
    path: `${B}/demo-call`,
    summary: 'Landing demo-call line: AI Call Sathi’s own Twilio account (token is write-only)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: demoCallSettingSchema,
    responses: { 200: 'PlatformSettingsDTO', 422: 'Incomplete for live / no encryption key' },
    handler: async (ctx) => {
      const b = ctx.body;
      const cfg = ctx.deps.config;
      if (b.authToken && !cfg.credentialsKeyring) throw fail(422, 'ENCRYPTION_KEY_MISSING');
      const rows = await svc(ctx, readRows);
      const stored = rows.find((r) => r.key === 'demo_call');
      const hasToken = !!b.authToken || !!stored?.secret;
      if (b.mode === 'live') {
        const missing = [!b.accountSid && 'accountSid', !hasToken && 'authToken', !b.fromNumber && 'fromNumber', !b.verifyServiceSid && !cfg.otpSms && 'verifyServiceSid', !cfg.voice.publicApiUrl && 'publicApiUrl'].filter(Boolean);
        if (missing.length) throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing });
      }
      const value = { mode: b.mode, accountSid: b.accountSid, fromNumber: b.fromNumber, verifyServiceSid: b.verifyServiceSid };
      const secret = b.authToken ? encryptToken(cfg, b.authToken) : undefined;
      return { data: await save(ctx, 'demo_call', value, { mode: b.mode, tokenChanged: !!b.authToken }, secret) };
    },
  }),
  defineRoute({
    method: 'put',
    path: `${B}/demo-testers`,
    summary: 'Staff test numbers for the live demo call: may skip calling hours and daily limits (never visitors)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: demoTestersSettingSchema,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => {
      const b = ctx.body;
      const value = b.numbers.length ? { numbers: b.numbers, ignoreHours: b.ignoreHours, skipDailyLimits: b.skipDailyLimits } : null;
      return { data: await save(ctx, 'demo_testers', value, { count: b.numbers.length, ignoreHours: b.ignoreHours, skipDailyLimits: b.skipDailyLimits }) };
    },
  }),
  defineRoute({
    method: 'put',
    path: `${B}/demo-voice`,
    summary: 'Demo-call voice: Sarvam AI (AI Call Sathi’s own key, write-only) and the speaker',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: demoVoiceSettingSchema,
    responses: { 200: 'PlatformSettingsDTO', 422: 'No API key / no encryption key' },
    handler: async (ctx) => {
      const b = ctx.body;
      const cfg = ctx.deps.config;
      if (b.apiKey && !cfg.credentialsKeyring) throw fail(422, 'ENCRYPTION_KEY_MISSING');
      if (b.enabled && !b.apiKey && !currentVoiceKey(cfg, await svc(ctx, readRows))) throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing: ['apiKey'] });
      const secret = b.apiKey ? encryptVoiceKey(cfg, b.apiKey) : undefined;
      return { data: await save(ctx, 'demo_voice', { enabled: b.enabled, speaker: b.speaker }, { enabled: b.enabled, speaker: b.speaker, keyChanged: !!b.apiKey }, secret) };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/demo-voice`,
    summary: 'Forget the admin demo-voice settings (falls back to .env)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => ({ data: await save(ctx, 'demo_voice', null, { cleared: true }) }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/demo-voice/test`,
    summary: 'Speak the demo greeting with a Sarvam voice (uses a little Sarvam credit; no call)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: demoVoiceTestSchema,
    responses: { 200: 'DemoVoiceTestResultDTO' },
    handler: async (ctx) => {
      const key = ctx.body.apiKey ?? currentVoiceKey(ctx.deps.config, await svc(ctx, readRows));
      if (!key) throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing: ['apiKey'] });
      const text = demoLines(ctx.body.language, '', 0)[0]!;
      const r = await sarvamSpeak(ctx.deps.providerFetch ?? fetch, key, text, ctx.body.language, ctx.body.speaker);
      const data: DemoVoiceTestResultDTO = 'audio' in r ? { ok: true, audio: r.audio.toString('base64') } : { ok: false, error: r.error };
      return { data };
    },
  }),
  defineRoute({
    method: 'put',
    path: `${B}/billing`,
    summary: 'Subscription billing: mode and AI Call Sathi’s own Razorpay / Stripe keys (secrets write-only). Live needs confirm = "LIVE".',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: billingSettingSchema,
    responses: { 200: 'PlatformSettingsDTO', 422: 'Incomplete / keys do not match the mode / not confirmed' },
    handler: async (ctx) => {
      const b = ctx.body;
      const cfg = ctx.deps.config;
      if (b.mode === 'mock' && isProduction(cfg)) throw fail(422, 'SIMULATOR_NOT_ALLOWED_IN_PRODUCTION');
      if (b.mode === 'live' && cfg.billing.mode !== 'live' && b.confirm !== 'LIVE') throw fail(422, 'LIVE_CONFIRMATION_REQUIRED');
      const typed = [b.razorpay?.keySecret, b.razorpay?.webhookSecret, b.stripe?.secretKey, b.stripe?.webhookSecret].some(Boolean);
      if (typed && !cfg.credentialsKeyring) throw fail(422, 'ENCRYPTION_KEY_MISSING');

      // Merge with what is saved: omitted secrets are kept, null removes a provider.
      const stored = currentBillingRow(cfg, await svc(ctx, readRows));
      const secrets: BillingSecrets = { ...(stored?.secrets ?? {}) };
      let razorpayKeyId = stored?.razorpayKeyId;
      if (b.razorpay === null) {
        razorpayKeyId = undefined;
        delete secrets.razorpayKeySecret;
        delete secrets.razorpayWebhookSecret;
      } else if (b.razorpay) {
        razorpayKeyId = b.razorpay.keyId ?? razorpayKeyId;
        if (b.razorpay.keySecret) secrets.razorpayKeySecret = b.razorpay.keySecret;
        if (b.razorpay.webhookSecret) secrets.razorpayWebhookSecret = b.razorpay.webhookSecret;
      }
      if (b.stripe === null) {
        delete secrets.stripeSecretKey;
        delete secrets.stripeWebhookSecret;
      } else if (b.stripe) {
        if (b.stripe.secretKey) secrets.stripeSecretKey = b.stripe.secretKey;
        if (b.stripe.webhookSecret) secrets.stripeWebhookSecret = b.stripe.webhookSecret;
      }

      // A provider is either complete or absent; its keys must match the mode.
      const rzpFields = { keyId: razorpayKeyId, keySecret: secrets.razorpayKeySecret, webhookSecret: secrets.razorpayWebhookSecret };
      const stripeFields = { secretKey: secrets.stripeSecretKey, webhookSecret: secrets.stripeWebhookSecret };
      for (const [provider, fields] of [['razorpay', rzpFields], ['stripe', stripeFields]] as const) {
        const missing = Object.entries(fields).filter(([, v]) => !v).map(([k]) => k);
        if (missing.length && missing.length < Object.keys(fields).length) throw fail(422, 'BILLING_SETTINGS_INCOMPLETE', { provider, missing });
      }
      if (b.mode !== 'mock') {
        const pre = billingKeyPrefix(b.mode);
        if (razorpayKeyId && !razorpayKeyId.startsWith(pre.razorpay)) throw fail(422, 'BILLING_KEY_MODE_MISMATCH', { provider: 'razorpay', expected: pre.razorpay });
        if (secrets.stripeSecretKey && !secrets.stripeSecretKey.startsWith(pre.stripe)) throw fail(422, 'BILLING_KEY_MODE_MISMATCH', { provider: 'stripe', expected: pre.stripe });
      }

      const hasSecrets = Object.values(secrets).some(Boolean);
      const secret = hasSecrets ? encryptBillingSecrets(cfg, secrets) : null;
      const meta = { mode: b.mode, razorpay: b.razorpay === null ? 'removed' : b.razorpay ? 'updated' : 'unchanged', stripe: b.stripe === null ? 'removed' : b.stripe ? 'updated' : 'unchanged' };
      return { data: await save(ctx, 'billing', { mode: b.mode, ...(razorpayKeyId ? { razorpayKeyId } : {}) }, meta, secret) };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/billing`,
    summary: 'Forget the admin billing settings (falls back to .env)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => ({ data: await save(ctx, 'billing', null, { cleared: true }) }),
  }),
  defineRoute({
    method: 'put',
    path: `${B}/otp`,
    summary: 'One-time SMS codes: MSG91 (AI Call Sathi’s own account; auth key write-only). Off = Twilio Verify.',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: otpSmsSettingSchema,
    responses: { 200: 'PlatformSettingsDTO', 422: 'Incomplete / no encryption key / live demo would lose its code sender' },
    handler: async (ctx) => {
      const b = ctx.body;
      const cfg = ctx.deps.config;
      if (b.authKey && !cfg.credentialsKeyring) throw fail(422, 'ENCRYPTION_KEY_MISSING');
      const stored = currentOtpCreds(cfg, await svc(ctx, readRows));
      if (b.enabled) {
        const missing = [!b.authKey && !stored.authKey && 'authKey', !b.templateId && !stored.templateId && 'templateId'].filter(Boolean);
        if (missing.length) throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing });
      } else if (cfg.demoCall.mode === 'live' && !cfg.demoCall.twilio?.verifyServiceSid) {
        // Turning MSG91 off would leave live demo calls without any way to send codes.
        throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing: ['verifyServiceSid'] });
      }
      const secret = b.authKey ? encryptOtpKey(cfg, b.authKey) : undefined;
      return { data: await save(ctx, 'otp_sms', { enabled: b.enabled, templateId: b.templateId ?? stored.templateId }, { provider: 'msg91', enabled: b.enabled, keyChanged: !!b.authKey }, secret) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/otp/test`,
    summary: 'Send one real MSG91 test code to a staff mobile (uses a little MSG91 credit)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    body: otpTestSchema,
    responses: { 200: 'OtpTestResultDTO' },
    handler: async (ctx) => {
      const c = currentOtpCreds(ctx.deps.config, await svc(ctx, readRows));
      if (!c.authKey || !c.templateId) throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing: [!c.authKey && 'authKey', !c.templateId && 'templateId'].filter(Boolean) });
      const r = await msg91SendOtp(ctx.deps.providerFetch ?? fetch, { authKey: c.authKey, templateId: c.templateId }, ctx.body.phone, DEMO_LIMITS.otpMinutes);
      const data: OtpTestResultDTO = r.ok ? { ok: true } : { ok: false, error: r.message };
      return { data };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/demo-call`,
    summary: 'Forget the admin demo-call settings (falls back to .env)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    responses: { 200: 'PlatformSettingsDTO' },
    handler: async (ctx) => ({ data: await save(ctx, 'demo_call', null, { cleared: true }) }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/demo-call/test`,
    summary: 'Check the demo-call Twilio account, Verify service and caller number (no call, no SMS)',
    tag: TAG,
    superadmin: true,
    sensitive: true,
    responses: { 200: 'DemoCallTestResultDTO' },
    handler: async (ctx) => {
      const c = currentDemoCreds(ctx.deps.config, await svc(ctx, readRows));
      if (!c.accountSid || !c.authToken) throw fail(422, 'DEMO_SETTINGS_INCOMPLETE', { missing: [!c.accountSid && 'accountSid', !c.authToken && 'authToken'].filter(Boolean) });
      const f = ctx.deps.providerFetch ?? fetch;
      const sid = encodeURIComponent(c.accountSid);
      const acc = await twilioGet(f, `https://api.twilio.com/2010-04-01/Accounts/${sid}.json`, c.accountSid, c.authToken);
      const ver = c.verifyServiceSid ? await twilioGet(f, `https://verify.twilio.com/v2/Services/${encodeURIComponent(c.verifyServiceSid)}`, c.accountSid, c.authToken) : { ok: false as const, error: 'Verify Service SID not set' };
      let from: DemoCallTestResultDTO['fromNumber'] = { ok: false, error: 'From number not set' };
      if (c.fromNumber) {
        // A bought/trial Twilio number, or a verified caller ID (your own phone), can place calls.
        const q = `?PhoneNumber=${encodeURIComponent(c.fromNumber)}`;
        const n = await twilioGet(f, `https://api.twilio.com/2010-04-01/Accounts/${sid}/IncomingPhoneNumbers.json${q}`, c.accountSid, c.authToken);
        if (!n.ok) from = { ok: false, error: n.error };
        else if ((n.json.incoming_phone_numbers ?? []).length) from = { ok: true, kind: 'twilio_number' };
        else {
          const v = await twilioGet(f, `https://api.twilio.com/2010-04-01/Accounts/${sid}/OutgoingCallerIds.json${q}`, c.accountSid, c.authToken);
          // Limited-trial "temporary trial numbers" can place calls but are not listed by these APIs.
          from = v.ok && (v.json.outgoing_caller_ids ?? []).length
            ? { ok: true, kind: 'verified_caller_id' }
            : { ok: false, kind: 'unlisted', error: 'Not listed in this account. If it is your Twilio trial number it can still work — place a test demo call. Otherwise check the + country code (e.g. +91…).' };
        }
      }
      const data: DemoCallTestResultDTO = {
        account: acc.ok ? { ok: true, name: acc.json.friendly_name, type: acc.json.type, status: acc.json.status } : { ok: false, error: acc.error },
        verify: ver.ok ? { ok: true, name: ver.json.friendly_name } : { ok: false, error: ver.error },
        fromNumber: from,
      };
      return { data };
    },
  }),
];
