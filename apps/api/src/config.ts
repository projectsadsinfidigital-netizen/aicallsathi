import { INTEGRATION_ENVIRONMENTS } from '@voxlead/shared-types';
import { z } from 'zod';

const booleanish = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /** Integration environment. Defaults to mock; never switched automatically. */
  VOXLEAD_INTEGRATION_MODE: z.enum(INTEGRATION_ENVIRONMENTS).default('mock'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: booleanish,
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
});

export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  logLevel: string;
  integrationMode: (typeof INTEGRATION_ENVIRONMENTS)[number];
  database: { url: string; ssl: boolean; poolMax: number };
  supabase: { url: string; jwtSecret?: string; jwtIssuer: string };
  corsOrigins: string[];
  publicAppUrl: string;
  trustProxyHops: number;
  enableApiDocs: boolean;
  rateLimit: { windowMs: number; max: number; sensitiveMax: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid API environment configuration:\n${issues}\nSee .env.example.`);
  }
  const e = parsed.data;
  const supabaseUrl = e.SUPABASE_URL.replace(/\/+$/, '');
  return {
    nodeEnv: e.NODE_ENV,
    port: e.API_PORT,
    host: e.API_HOST,
    logLevel: e.LOG_LEVEL,
    integrationMode: e.VOXLEAD_INTEGRATION_MODE,
    database: { url: e.DATABASE_URL, ssl: e.DATABASE_SSL, poolMax: e.DATABASE_POOL_MAX },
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
  };
}
