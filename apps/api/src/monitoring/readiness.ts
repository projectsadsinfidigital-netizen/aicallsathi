/**
 * Pilot / production readiness checks, shown on the Superadmin System page and
 * logged at startup. Reports configuration only: never values of secrets.
 */
import type { Queryable } from '@voxlead/database';
import type { ApiConfig } from '../config.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface ReadinessCheck {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);
const check = (key: string, label: string, status: CheckStatus, detail: string): ReadinessCheck => ({ key, label, status, detail });

export function configChecks(config: ApiConfig, opts: { schedulerEnabled: boolean }): ReadinessCheck[] {
  const prod = config.nodeEnv === 'production';
  const b = config.billing;
  const providers = [b.razorpay && 'Razorpay', b.stripe && 'Stripe'].filter(Boolean).join(', ');
  const badCors = config.corsOrigins.filter((o) => !o.startsWith('https://') || isLocal(o));
  const dbLocal = /@(localhost|127\.0\.0\.1)[:/]|^pglite:/i.test(config.database.url);
  return [
    check('environment', 'Environment', prod ? 'ok' : 'warn', prod ? 'NODE_ENV=production (simulators disabled).' : `NODE_ENV=${config.nodeEnv}: simulators and mock data are allowed.`),
    check(
      'integration_mode',
      'Integration mode',
      config.integrationMode === 'live' ? 'ok' : 'warn',
      config.integrationMode === 'live' ? 'Live: customers connect their own provider accounts.' : `${config.integrationMode}: customers cannot place real calls or send real messages.`,
    ),
    check(
      'billing',
      'Subscription billing',
      b.mode === 'live' ? (providers ? 'ok' : 'fail') : 'warn',
      b.mode === 'live' ? (providers ? `Live with ${providers}.` : 'Live, but no payment provider has complete credentials (checkout returns 503).') : `${b.mode}: no real payments are taken.`,
    ),
    check('encryption_key', 'Credential encryption key', config.credentialsKeyring ? 'ok' : 'fail', config.credentialsKeyring ? 'Set (provider credentials are encrypted).' : 'CREDENTIALS_ENCRYPTION_KEY is not set: real provider accounts cannot be connected.'),
    check(
      'public_api_url',
      'Public API URL',
      config.voice.publicApiUrl ? 'ok' : 'fail',
      config.voice.publicApiUrl ? config.voice.publicApiUrl : 'Not set: provider webhooks (calls, SMS), the website embed snippet and email unsubscribe links will not work.',
    ),
    check('public_app_url', 'Dashboard URL', config.publicAppUrl.startsWith('https://') && !isLocal(config.publicAppUrl) ? 'ok' : 'warn', `${config.publicAppUrl} (used in invitation links).`),
    check('cors', 'CORS origins', badCors.length ? 'warn' : 'ok', badCors.length ? `Not HTTPS or local: ${badCors.join(', ')}` : config.corsOrigins.join(', ')),
    check('api_docs', 'API docs', prod && config.enableApiDocs ? 'warn' : 'ok', config.enableApiDocs ? 'Enabled at /api/docs.' : 'Disabled.'),
    check('trust_proxy', 'Reverse proxy', config.trustProxyHops > 0 ? 'ok' : 'warn', config.trustProxyHops > 0 ? `TRUST_PROXY_HOPS=${config.trustProxyHops}.` : 'TRUST_PROXY_HOPS=0: behind a load balancer, rate limits and audit IPs would use the proxy address.'),
    check('database_tls', 'Database TLS', config.database.ssl || dbLocal ? 'ok' : 'warn', config.database.ssl ? 'TLS enabled.' : dbLocal ? 'Local database.' : 'DATABASE_SSL is off for a remote database.'),
    check('scheduler', 'Automation scheduler', opts.schedulerEnabled ? 'ok' : 'warn', opts.schedulerEnabled ? 'Runs in this API process.' : 'Disabled (SCHEDULER_ENABLED=false): campaigns and workflows will not run on this instance.'),
    check('rate_limit_store', 'Rate-limit store', 'warn', 'In memory: correct for one API instance. Use a shared (Redis) store before running several instances.'),
    check(
      'demo_call',
      'Landing demo call',
      config.demoCall.mode === 'live' || !prod ? 'ok' : 'warn',
      config.demoCall.mode === 'live' ? 'Live (AI Call Sathi’s own Twilio account).' : 'Simulated in the browser.',
    ),
  ];
}

export async function databaseChecks(tx: Queryable): Promise<ReadinessCheck[]> {
  const admins = (await tx.query<{ n: number }>(`select count(*)::int as n from public.platform_admins`)).rows[0]!.n;
  const plans = (
    await tx.query<{ n: number }>(
      `select count(distinct pl.id)::int as n from public.plans pl join public.plan_prices pp on pp.plan_id = pl.id
        where pl.status = 'active' and pl.is_public and pp.status = 'active'`,
    )
  ).rows[0]!.n;
  return [
    check('superadmins', 'Superadmins', admins > 0 ? 'ok' : 'fail', `${admins} platform staff account(s).`),
    check('plans', 'Public plans', plans > 0 ? 'ok' : 'fail', plans > 0 ? `${plans} public plan(s) with an active price.` : 'No public plan with an active price: nobody can subscribe.'),
  ];
}
