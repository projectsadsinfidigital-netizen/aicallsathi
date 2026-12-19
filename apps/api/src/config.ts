import { BILLING_MODES, INTEGRATION_ENVIRONMENTS, type BillingMode } from '@voxlead/shared-types';
import { z } from 'zod';
import { parseKey, type Keyring } from './integrations/crypto.js';

const booleanish = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const optionalSecret = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /**
   * Integration environment. Development/test default to mock; production defaults to
   * live and never allows mock (see assertProduction). Never switched automatically.
   */
  VOXLEAD_INTEGRATION_MODE: z.enum(INTEGRATION_ENVIRONMENTS).optional(),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: booleanish,
  /** Path to a PEM CA certificate to trust (Supabase's root CA for hosted projects). */
  DATABASE_SSL_CA_FILE: z.string().optional().or(z.literal('').transform(() => undefined)),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  SUPABASE_URL: z.url(),
  /** Legacy HS256 JWT secret (local Supabase CLI). Omit to verify via JWKS only. */
  SUPABASE_JWT_SECRET: z.string().min(32).optional().or(z.literal('').transform(() => undefined)),
  /** Expected `iss` claim. Defaults to `${SUPABASE_URL}/auth/v1`. */
  SUPABASE_JWT_ISSUER: z.string().optional(),

  /** Comma-separated list of browser origins allowed by CORS. */
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  /** Public URL of the customer dashboard, used to build invitation links. */
  PUBLIC_APP_URL: z.url().default('http://localhost:5173'),
  /** Number of trusted reverse-proxy hops in front of the API (for client IPs). */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  ENABLE_API_DOCS: booleanish,

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
  RATE_LIMIT_SENSITIVE_MAX: z.coerce.number().int().min(1).default(20),

  /**
   * VoxLead subscription billing environment (VoxLead's OWN Razorpay/Stripe
   * merchant accounts — never customer provider usage). Defaults to mock and is
   * never switched automatically.
   */
  BILLING_MODE: z.enum(BILLING_MODES).optional(),
  BILLING_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(7),
  BILLING_ALLOW_PAUSE: booleanish,
  RAZORPAY_KEY_ID: optionalSecret,
  RAZORPAY_KEY_SECRET: optionalSecret,
  RAZORPAY_WEBHOOK_SECRET: optionalSecret,
  STRIPE_SECRET_KEY: optionalSecret,
  STRIPE_WEBHOOK_SECRET: optionalSecret,

  /** 32 random bytes, base64. Encrypts customers' provider credentials. Required to store real credentials. */
  CREDENTIALS_ENCRYPTION_KEY: optionalSecret,
  /** The previous key during rotation (still decrypts, never encrypts). */
  CREDENTIALS_ENCRYPTION_KEY_PREVIOUS: optionalSecret,

  /**
   * Public HTTPS base URL of this API as providers reach it (e.g. an ngrok/Cloudflare
   * tunnel in development). Required for real calls: providers send call events here.
   */
  PUBLIC_API_URL: z.url({ protocol: /^https$/ }).optional().or(z.literal('').transform(() => undefined)),
  MAX_ACTIVE_CALLS_PER_ORG: z.coerce.number().int().min(1).max(100).default(5),

  /**
   * Landing-page "Get a demo call". simulated (default) = OTP code shown on screen and
   * an in-browser call; live = real SMS OTP (Twilio Verify) and a real call, placed
   * from VoxLead's OWN Twilio account below (never a customer's or a personal account).
   */
  DEMO_CALL_MODE: z.enum(['simulated', 'live']).default('simulated'),
  DEMO_TWILIO_ACCOUNT_SID: z.string().regex(/^AC[0-9a-fA-F]{32}$/).optional().or(z.literal('').transform(() => undefined)),
  DEMO_TWILIO_AUTH_TOKEN: optionalSecret,
  DEMO_TWILIO_FROM_NUMBER: z.string().regex(/^\+[1-9]\d{7,14}$/).optional().or(z.literal('').transform(() => undefined)),
  DEMO_TWILIO_VERIFY_SERVICE_SID: z.string().regex(/^VA[0-9a-fA-F]{32}$/).optional().or(z.literal('').transform(() => undefined)),
  /**
   * VoxLead's OWN Sarvam AI key: Indian-language voice (Bulbul TTS) for live demo calls
   * only. Unset = Twilio's built-in voices. Never used for customer calls.
   */
  SARVAM_API_KEY: optionalSecret,
  /** Bulbul v3 voice name (default: priya, female). */
  SARVAM_SPEAKER: z.string().regex(/^[a-z]+$/).optional().or(z.literal('').transform(() => undefined)),

  /** Data retention (days) for operational tables; see monitoring/retention.ts. */
  RETENTION_API_REQUEST_LOG_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  RETENTION_AUTOMATION_EVENT_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  RETENTION_WEBSITE_EVENT_DAYS: z.coerce.number().int().min(30).max(3650).default(395),
  /** Shown on the Superadmin System page (e.g. a git commit or release tag). */
  APP_VERSION: z.string().max(64).optional(),
});

export interface DemoCallConfig {
  mode: 'simulated' | 'live';
  /** verifyServiceSid is not needed when MSG91 sends the codes (ApiConfig.otpSms). */
  twilio?: { accountSid: string; authToken: string; fromNumber: string; verifyServiceSid?: string };
  /** Staff test numbers (set in the admin panel): may skip calling hours / daily limits. */
  testers?: { numbers: string[]; ignoreHours: boolean; skipDailyLimits: boolean };
}

function resolveDemoCall(e: z.infer<typeof envSchema>): DemoCallConfig {
  if (e.DEMO_CALL_MODE === 'simulated') return { mode: 'simulated' };
  const missing = (['DEMO_TWILIO_ACCOUNT_SID', 'DEMO_TWILIO_AUTH_TOKEN', 'DEMO_TWILIO_FROM_NUMBER', 'DEMO_TWILIO_VERIFY_SERVICE_SID', 'PUBLIC_API_URL'] as const).filter((k) => !e[k]);
  if (missing.length) throw new Error(`DEMO_CALL_MODE=live needs: ${missing.join(', ')}. See .env.example.`);
  return {
    mode: 'live',
    twilio: { accountSid: e.DEMO_TWILIO_ACCOUNT_SID!, authToken: e.DEMO_TWILIO_AUTH_TOKEN!, fromNumber: e.DEMO_TWILIO_FROM_NUMBER!, verifyServiceSid: e.DEMO_TWILIO_VERIFY_SERVICE_SID! },
  };
}

function resolveKeyring(e: z.infer<typeof envSchema>): Keyring | undefined {
  if (!e.CREDENTIALS_ENCRYPTION_KEY) return undefined;
  const previous = e.CREDENTIALS_ENCRYPTION_KEY_PREVIOUS ? parseKey(e.CREDENTIALS_ENCRYPTION_KEY_PREVIOUS) : undefined;
  return { current: parseKey(e.CREDENTIALS_ENCRYPTION_KEY), previous };
}

export interface BillingConfig {
  mode: BillingMode;
  graceDays: number;
  allowPause: boolean;
  razorpay?: { keyId: string; keySecret: string; webhookSecret: string };
  stripe?: { secretKey: string; webhookSecret: string };
}

/**
 * Resolves provider credentials for the billing mode. Credentials must match the
 * mode (test keys in sandbox, live keys in live) so a misconfiguration can never
 * charge real money from a sandbox deployment or vice versa. Providers with
 * incomplete credentials are simply unavailable (checkout returns 503).
 */
export function resolveBillingConfig(e: z.infer<typeof envSchema>): BillingConfig {
  const mode = e.BILLING_MODE ?? (e.NODE_ENV === 'production' ? 'live' : 'mock');
  const config: BillingConfig = { mode, graceDays: e.BILLING_GRACE_DAYS, allowPause: e.BILLING_ALLOW_PAUSE };
  if (mode === 'mock') return config;

  const rzpPrefix = mode === 'live' ? 'rzp_live_' : 'rzp_test_';
  if (e.RAZORPAY_KEY_ID && e.RAZORPAY_KEY_SECRET && e.RAZORPAY_WEBHOOK_SECRET) {
    if (!e.RAZORPAY_KEY_ID.startsWith(rzpPrefix)) {
      throw new Error(`BILLING_MODE=${mode} requires a Razorpay key id starting with "${rzpPrefix}".`);
    }
    config.razorpay = { keyId: e.RAZORPAY_KEY_ID, keySecret: e.RAZORPAY_KEY_SECRET, webhookSecret: e.RAZORPAY_WEBHOOK_SECRET };
  }
  const stripePrefix = mode === 'live' ? 'sk_live_' : 'sk_test_';
  if (e.STRIPE_SECRET_KEY && e.STRIPE_WEBHOOK_SECRET) {
    if (!e.STRIPE_SECRET_KEY.startsWith(stripePrefix)) {
      throw new Error(`BILLING_MODE=${mode} requires a Stripe secret key starting with "${stripePrefix}".`);
    }
    config.stripe = { secretKey: e.STRIPE_SECRET_KEY, webhookSecret: e.STRIPE_WEBHOOK_SECRET };
  }
  return config;
}

export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  logLevel: string;
  integrationMode: (typeof INTEGRATION_ENVIRONMENTS)[number];
  database: { url: string; ssl: boolean; sslCaFile?: string; poolMax: number };
  supabase: { url: string; jwtSecret?: string; jwtIssuer: string };
  corsOrigins: string[];
  publicAppUrl: string;
  trustProxyHops: number;
  enableApiDocs: boolean;
  rateLimit: { windowMs: number; max: number; sensitiveMax: number };
  billing: BillingConfig;
  /** Undefined when CREDENTIALS_ENCRYPTION_KEY is not set (only mock integrations can be connected). */
  credentialsKeyring?: Keyring;
  voice: { publicApiUrl?: string; maxActiveCallsPerOrg: number };
  demoCall: DemoCallConfig;
  /** VoxLead's own Sarvam key (demo-call voice only). */
  sarvam?: { apiKey: string; speaker?: string };
  /** AI Call Sathi's own MSG91 account for OTP SMS (admin panel only). Unset = Twilio Verify. */
  otpSms?: { provider: 'msg91'; authKey: string; templateId: string };
  retention?: { apiRequestLogDays: number; processedAutomationEventDays: number; websiteEventDays: number };
  appVersion?: string;
}

/** Production: no simulators anywhere (mock accounts, simulated demo calls, mock billing). */
export function isProduction(config: Pick<ApiConfig, 'nodeEnv'>): boolean {
  return config.nodeEnv === 'production';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid API environment configuration:\n${issues}\nSee .env.example.`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';
  const integrationMode = e.VOXLEAD_INTEGRATION_MODE ?? (production ? 'live' : 'mock');
  if (production) {
    // Production never runs simulators: customers connect their own provider accounts.
    const bad = [
      integrationMode === 'mock' && 'VOXLEAD_INTEGRATION_MODE=mock is not allowed in production (use live, or sandbox for a staging server).',
      e.BILLING_MODE === 'mock' && 'BILLING_MODE=mock is not allowed in production (use live, or sandbox for a staging server).',
      !e.CREDENTIALS_ENCRYPTION_KEY && 'CREDENTIALS_ENCRYPTION_KEY is required in production (encrypts provider credentials).',
    ].filter(Boolean);
    if (bad.length) throw new Error(`Invalid production configuration:\n  - ${bad.join('\n  - ')}\nSee .env.example.`);
  }
  const supabaseUrl = e.SUPABASE_URL.replace(/\/+$/, '');
  return {
    nodeEnv: e.NODE_ENV,
    port: e.API_PORT,
    host: e.API_HOST,
    logLevel: e.LOG_LEVEL,
    integrationMode,
    database: {
      url: e.DATABASE_URL,
      ssl: e.DATABASE_SSL,
      sslCaFile: e.DATABASE_SSL_CA_FILE,
      poolMax: e.DATABASE_POOL_MAX,
    },
    supabase: {
      url: supabaseUrl,
      jwtSecret: e.SUPABASE_JWT_SECRET,
      jwtIssuer: e.SUPABASE_JWT_ISSUER ?? `${supabaseUrl}/auth/v1`,
    },
    corsOrigins: e.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
    publicAppUrl: e.PUBLIC_APP_URL.replace(/\/+$/, ''),
    trustProxyHops: e.TRUST_PROXY_HOPS,
    enableApiDocs: e.ENABLE_API_DOCS || e.NODE_ENV !== 'production',
    rateLimit: {
      windowMs: e.RATE_LIMIT_WINDOW_MS,
      max: e.RATE_LIMIT_MAX,
      sensitiveMax: e.RATE_LIMIT_SENSITIVE_MAX,
    },
    billing: resolveBillingConfig(e),
    credentialsKeyring: resolveKeyring(e),
    voice: { publicApiUrl: e.PUBLIC_API_URL?.replace(/\/+$/, ''), maxActiveCallsPerOrg: e.MAX_ACTIVE_CALLS_PER_ORG },
    demoCall: resolveDemoCall(e),
    sarvam: e.SARVAM_API_KEY ? { apiKey: e.SARVAM_API_KEY, speaker: e.SARVAM_SPEAKER } : undefined,
    retention: {
      apiRequestLogDays: e.RETENTION_API_REQUEST_LOG_DAYS,
      processedAutomationEventDays: e.RETENTION_AUTOMATION_EVENT_DAYS,
      websiteEventDays: e.RETENTION_WEBSITE_EVENT_DAYS,
    },
    appVersion: e.APP_VERSION || undefined,
  };
}
