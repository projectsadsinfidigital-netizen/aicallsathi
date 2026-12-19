/**
 * "Get a demo call" on the landing page (no sign-in). A real call is placed only
 * after the visitor ticks consent AND proves the number with an SMS OTP, within
 * per-number / per-IP / hourly limits and Indian calling hours. In simulated mode
 * (default) the code is shown on screen and the call plays in the browser.
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import { DEMO_LANGUAGE_INFO, DEMO_LANGUAGES, type AdminDemoCallDTO, type DemoCallConfigDTO, type DemoCallStartedDTO, type DemoCallStatusDTO, type DemoLanguage } from '@voxlead/shared-types';
import { demoCallStartSchema, demoCallTokenSchema, demoCallVerifySchema } from '@voxlead/validation';
import { timingSafeEqual } from 'node:crypto';
import { isProduction, type ApiConfig } from '../config.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute, type HandlerContext } from '../http/route.js';
import { createTwilioCall } from '../voice/twilio.js';
import { checkDemoOtp, DEMO_CONSENT_TEXT, DEMO_LIMITS, hashIp, maskPhone, newOtp, newToken, sendDemoOtp, sha256, withinCallingHours } from '../demo-call/service.js';

type Row = Record<string, any>;
type Ctx = HandlerContext<any, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const TAG = 'Demo call (public)';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const svc = <T>(ctx: Ctx, fn: (tx: Queryable) => Promise<T>) => withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip, userAgent: ctx.req.get('user-agent') }, fn);
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Loads a request by id and the browser's token (constant-time compare). */
async function loadRequest(tx: Queryable, id: string, token: string, lock = false): Promise<Row> {
  if (!UUID_RE.test(id)) throw fail(404, 'DEMO_NOT_FOUND');
  const r = (await tx.query<Row>(`select * from public.demo_call_requests where id = $1 ${lock ? 'for update' : ''}`, [id])).rows[0];
  if (!r || !sameHash(r.token_hash, sha256(token))) throw fail(404, 'DEMO_NOT_FOUND');
  return r;
}

/** What visitors see: production never offers the simulated (on-screen code) demo. */
function publicMode(config: ApiConfig): DemoCallConfigDTO['mode'] {
  return isProduction(config) && config.demoCall.mode !== 'live' ? 'off' : config.demoCall.mode;
}

function assertAvailable(ctx: Ctx) {
  if (publicMode(ctx.deps.config) === 'off') throw fail(503, 'DEMO_UNAVAILABLE');
}

function demoBase(ctx: Ctx) {
  return `${ctx.deps.config.voice.publicApiUrl}/api/v1/webhooks/demo-call`;
}

/** Places the real call (live mode). Returns the new status and any provider error. */
async function placeCall(ctx: Ctx, r: Row): Promise<{ status: string; sid: string | null; error: string | null }> {
  const t = ctx.deps.config.demoCall.twilio!;
  const base = demoBase(ctx);
  const res = await createTwilioCall(ctx.deps.providerFetch ?? fetch, { accountSid: t.accountSid, authToken: t.authToken }, {
    to: r.phone_e164,
    from: t.fromNumber,
    answerUrl: `${base}/${r.id}/twiml?step=0`,
    statusUrl: `${base}/${r.id}/status`,
    record: false,
    recordingUrl: '',
  });
  if (res.ok && res.degraded) ctx.deps.logger.info({ demoCallId: r.id, degraded: res.degraded }, 'demo call placed with reduced Twilio parameters (trial account)');
  return res.ok ? { status: 'calling', sid: res.sid, error: null } : { status: 'failed', sid: null, error: res.message };
}

export const demoCallRoutes = [
  defineRoute({
    method: 'get',
    path: '/public/demo-call/config',
    summary: 'Demo call: mode, languages and consent wording',
    tag: TAG,
    auth: false,
    responses: { 200: 'DemoCallConfigDTO' },
    handler: async (ctx) => ({
      data: {
        mode: publicMode(ctx.deps.config),
        languages: DEMO_LANGUAGES.map((code) => ({ code, label: DEMO_LANGUAGE_INFO[code].label, native: DEMO_LANGUAGE_INFO[code].native })),
        consentText: DEMO_CONSENT_TEXT,
      } satisfies DemoCallConfigDTO,
    }),
  }),
  defineRoute({
    method: 'post',
    path: '/public/demo-call',
    summary: 'Request a demo call: sends a one-time code to the number (Indian mobiles)',
    tag: TAG,
    auth: false,
    sensitive: true,
    body: demoCallStartSchema,
    responses: { 201: 'DemoCallStartedDTO', 429: 'Limit reached' },
    handler: async (ctx) => {
      assertAvailable(ctx);
      const b = ctx.body;
      const cfg = ctx.deps.config.demoCall;
      // Bots fill the hidden field: answer like a success and do nothing.
      if (b.website?.trim()) return { status: 201, data: { requestId: '00000000-0000-4000-8000-000000000000', token: newToken(), phoneMasked: maskPhone(b.phone), expiresAt: new Date().toISOString() } };
      // Staff test numbers (admin panel) may skip calling hours / daily limits. Never visitors.
      const tester = cfg.testers?.numbers.includes(b.phone) ? cfg.testers : undefined;
      if (cfg.mode === 'live' && !withinCallingHours() && !tester?.ignoreHours) throw fail(422, 'DEMO_OUTSIDE_HOURS');
      const ipHash = hashIp(ctx.req.ip);
      const token = newToken();
      const otp = cfg.mode === 'simulated' ? newOtp() : null;
      const row = await svc(ctx, async (tx) => {
        const counts = (
          await tx.query<Row>(
            `select count(*) filter (where phone_e164 = $1)::int as by_phone,
                    count(*) filter (where phone_e164 = $1 and status in ('calling', 'in_progress', 'completed', 'simulated'))::int as calls_by_phone,
                    count(*) filter (where $2::text is not null and ip_hash = $2)::int as by_ip
               from public.demo_call_requests where created_at > now() - interval '24 hours' and mode = $3`,
            // Preview (simulated) runs never use up the allowance for real calls, and vice versa.
            [b.phone, ipHash, cfg.mode],
          )
        ).rows[0]!;
        const overLimit = counts.calls_by_phone >= DEMO_LIMITS.callsPerPhonePerDay || counts.by_phone >= DEMO_LIMITS.requestsPerPhonePerDay || counts.by_ip >= DEMO_LIMITS.requestsPerIpPerDay;
        if (overLimit && !tester?.skipDailyLimits) {
          throw fail(429, 'DEMO_LIMIT_REACHED');
        }
        return (
          await tx.query<Row>(
            `insert into public.demo_call_requests (name, phone_e164, language, mode, token_hash, otp_hash, otp_expires_at, consent_text, ip_hash, user_agent)
             values ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7), $8, $9, $10) returning *`,
            [b.name || null, b.phone, b.language, cfg.mode, sha256(token), otp ? sha256(otp) : null, DEMO_LIMITS.otpMinutes, DEMO_CONSENT_TEXT, ipHash, ctx.req.get('user-agent')?.slice(0, 300) ?? null],
          )
        ).rows[0]!;
      });
      if (cfg.mode === 'live') {
        const sent = await sendDemoOtp(ctx.deps.providerFetch ?? fetch, ctx.deps.config, b.phone, b.language as DemoLanguage);
        if (!sent.ok) {
          await svc(ctx, (tx) => tx.query(`update public.demo_call_requests set status = 'failed', error = $2 where id = $1`, [row.id, sent.message]));
          ctx.deps.logger.warn({ demoCallId: row.id, err: sent.message }, 'demo call OTP not sent');
          throw fail(502, 'DEMO_PROVIDER_ERROR');
        }
      }
      return {
        status: 201,
        data: { requestId: row.id, token, phoneMasked: maskPhone(b.phone), expiresAt: iso(row.otp_expires_at)!, ...(otp ? { devCode: otp } : {}) } satisfies DemoCallStartedDTO,
      };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/public/demo-call/:requestId/verify',
    summary: 'Check the one-time code; on success the demo call starts',
    tag: TAG,
    auth: false,
    sensitive: true,
    body: demoCallVerifySchema,
    responses: { 200: 'DemoCallStatusDTO' },
    handler: async (ctx) => {
      assertAvailable(ctx);
      const cfg = ctx.deps.config.demoCall;
      const fetchImpl = ctx.deps.providerFetch ?? fetch;
      // 1) Validate the code (attempts and expiry are enforced under a row lock).
      const r = await svc(ctx, async (tx) => {
        const r = await loadRequest(tx, ctx.params.requestId!, ctx.body.token, true);
        if (r.status !== 'otp_sent') return r;
        if (new Date(r.otp_expires_at) < new Date()) throw fail(410, 'DEMO_OTP_EXPIRED');
        if (r.otp_attempts >= DEMO_LIMITS.otpAttempts) throw fail(429, 'DEMO_OTP_LOCKED');
        await tx.query(`update public.demo_call_requests set otp_attempts = otp_attempts + 1 where id = $1`, [r.id]);
        return r;
      });
      if (r.status === 'otp_sent') {
        const ok = cfg.mode === 'simulated' ? !!r.otp_hash && sameHash(r.otp_hash, sha256(ctx.body.code)) : (await checkDemoOtp(fetchImpl, ctx.deps.config, r.phone_e164, ctx.body.code)) === 'approved';
        if (!ok) throw fail(422, 'DEMO_OTP_INVALID', { attemptsLeft: Math.max(0, DEMO_LIMITS.otpAttempts - r.otp_attempts - 1) });
        // 2) Verified: simulate in the browser, or place the real call.
        let next: { status: string; sid: string | null; error: string | null };
        if (r.mode === 'simulated') next = { status: 'simulated', sid: null, error: null };
        else {
          const recent = await svc(ctx, (tx) => tx.query<Row>(`select count(*)::int as n from public.demo_call_requests where mode = 'live' and provider_call_sid is not null and created_at > now() - interval '1 hour'`));
          next = recent.rows[0]!.n >= DEMO_LIMITS.liveCallsPerHour ? { status: 'failed', sid: null, error: 'Too many demo calls right now.' } : await placeCall(ctx, r);
        }
        await svc(ctx, (tx) =>
          tx.query(
            `update public.demo_call_requests set status = $2, provider_call_sid = $3, error = $4, verified_at = now(), otp_hash = null,
                    completed_at = case when $2 in ('simulated', 'failed') then now() else completed_at end where id = $1`,
            [r.id, next.status, next.sid, next.error],
          ),
        );
        if (next.error) ctx.deps.logger.warn({ demoCallId: r.id, err: next.error }, 'demo call not placed');
        return { data: { status: next.status, mode: r.mode, language: r.language, error: next.error ? messageFor('DEMO_PROVIDER_ERROR') : null } as DemoCallStatusDTO };
      }
      return { data: { status: r.status, mode: r.mode, language: r.language, error: null } as DemoCallStatusDTO };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/public/demo-call/:requestId/resend',
    summary: 'Send a new one-time code (counts toward the daily limit)',
    tag: TAG,
    auth: false,
    sensitive: true,
    body: demoCallTokenSchema,
    responses: { 200: 'DemoCallStartedDTO' },
    handler: async (ctx) => {
      assertAvailable(ctx);
      const cfg = ctx.deps.config.demoCall;
      const otp = cfg.mode === 'simulated' ? newOtp() : null;
      const r = await svc(ctx, async (tx) => {
        const r = await loadRequest(tx, ctx.params.requestId!, ctx.body.token, true);
        if (r.status !== 'otp_sent') throw fail(409, 'DEMO_ALREADY_VERIFIED');
        if (new Date(r.updated_at).getTime() > Date.now() - 30_000) throw fail(429, 'DEMO_RESEND_TOO_SOON');
        return (
          await tx.query<Row>(
            `update public.demo_call_requests set otp_hash = $2, otp_attempts = 0, otp_expires_at = now() + make_interval(mins => $3) where id = $1 returning *`,
            [r.id, otp ? sha256(otp) : null, DEMO_LIMITS.otpMinutes],
          )
        ).rows[0]!;
      });
      if (cfg.mode === 'live') {
        const sent = await sendDemoOtp(ctx.deps.providerFetch ?? fetch, ctx.deps.config, r.phone_e164, r.language);
        if (!sent.ok) throw fail(502, 'DEMO_PROVIDER_ERROR');
      }
      return { data: { requestId: r.id, token: ctx.body.token, phoneMasked: maskPhone(r.phone_e164), expiresAt: iso(r.otp_expires_at)!, ...(otp ? { devCode: otp } : {}) } satisfies DemoCallStartedDTO };
    },
  }),
  defineRoute({
    method: 'post',
    path: '/public/demo-call/:requestId/status',
    summary: 'Status of a demo call (for the browser that requested it)',
    tag: TAG,
    auth: false,
    body: demoCallTokenSchema,
    responses: { 200: 'DemoCallStatusDTO' },
    handler: async (ctx) => {
      const r = await svc(ctx, (tx) => loadRequest(tx, ctx.params.requestId!, ctx.body.token));
      return { data: { status: r.status, mode: r.mode, language: r.language, error: r.status === 'failed' ? messageFor('DEMO_CALL_FAILED') : null } satisfies DemoCallStatusDTO };
    },
  }),

  // ---------------------------------------------------------------- Superadmin
  defineRoute({
    method: 'delete',
    path: '/admin/demo-calls/:requestId',
    summary: 'Remove a demo request (e.g. your own test) so the number can request again today',
    tag: 'Superadmin: console',
    superadmin: true,
    sensitive: true,
    responses: { 204: 'Removed' },
    handler: async (ctx) => {
      if (!UUID_RE.test(ctx.params.requestId!)) throw fail(404, 'DEMO_NOT_FOUND');
      await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId, ip: ctx.req.ip }, async (tx) => {
        const r = (await tx.query<Row>(`delete from public.demo_call_requests where id = $1 returning id, mode, status`, [ctx.params.requestId])).rows[0];
        if (!r) throw fail(404, 'DEMO_NOT_FOUND');
        await tx.query(`select app.write_audit_log(null, 'platform.demo_call_removed', 'demo_call_request', $1, $2::jsonb)`, [r.id, JSON.stringify({ mode: r.mode, status: r.status })]);
      }, { actorUserId: ctx.userId });
    },
  }),
  defineRoute({
    method: 'get',
    path: '/admin/demo-calls',
    summary: 'Demo call requests from the landing page (AI Call Sathi prospects; latest 200)',
    tag: 'Superadmin: console',
    superadmin: true,
    responses: { 200: 'AdminDemoCallDTO[]' },
    handler: async (ctx) => {
      const { rows } = await withServiceContext(ctx.deps.db, { requestId: ctx.req.requestId }, (tx) =>
        tx.query<Row>(`select id, name, phone_e164, language, status, mode, error, created_at, completed_at from public.demo_call_requests order by created_at desc limit 200`),
      );
      return {
        data: rows.map((r): AdminDemoCallDTO => ({ id: r.id, name: r.name, phone: r.phone_e164, language: r.language, status: r.status, mode: r.mode, error: r.error, createdAt: iso(r.created_at)!, completedAt: iso(r.completed_at) })),
      };
    },
  }),
];
