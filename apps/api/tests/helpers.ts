import type { Database } from '@voxlead/database';
import { createTestDatabase, type TestUser } from '@voxlead/database/testing';
import { SignJWT } from 'jose';
import { pino } from 'pino';
import request from 'supertest';
import { API_BASE_PATH, createApp } from '../src/app.js';
import { createSupabaseTokenVerifier } from '../src/auth/token-verifier.js';
import type { ProviderRegistry } from '../src/billing/providers/index.js';
import { loadConfig, type ApiConfig } from '../src/config.js';
import type { DnsDeps } from '../src/website/verify.js';

export const TEST_JWT_SECRET = 'test-only-jwt-secret-with-at-least-32-chars';
export const TEST_SUPABASE_URL = 'http://supabase.test';
export const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;

export function testConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  const base = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'pglite://in-memory',
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_JWT_SECRET: TEST_JWT_SECRET,
    LOG_LEVEL: 'silent',
    RATE_LIMIT_MAX: '100000',
    RATE_LIMIT_SENSITIVE_MAX: '100000',
    PUBLIC_APP_URL: 'http://app.test',
    CORS_ORIGINS: 'http://app.test',
  });
  return { ...base, ...overrides, rateLimit: { ...base.rateLimit, ...overrides.rateLimit } };
}

type TestExtra = { billingProviders?: ProviderRegistry; providerFetch?: typeof fetch; dns?: DnsDeps };

export function buildTestApp(db: Database, overrides: Partial<ApiConfig> = {}, extra: TestExtra = {}) {
  const config = testConfig(overrides);
  const verifyToken = createSupabaseTokenVerifier({
    supabaseUrl: config.supabase.url,
    issuer: config.supabase.jwtIssuer,
    jwtSecret: config.supabase.jwtSecret,
  });
  return createApp({ config, db, verifyToken, logger: pino({ level: 'silent' }), ...extra });
}

export async function setupTestApp(overrides: Partial<ApiConfig> = {}, extra: TestExtra = {}) {
  const { db } = await createTestDatabase();
  const app = buildTestApp(db, overrides, extra);
  return { app, db };
}

export interface RecordedCall {
  method: string;
  url: string;
  body: string;
}

/**
 * A fake `fetch` for provider adapters: `routes` maps "METHOD /path" to a JSON
 * response (or a function of the request body). Unmatched requests get a 404.
 */
export function fakeFetch(routes: Record<string, unknown | ((body: string) => unknown)>, calls: RecordedCall[] = []) {
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ method, url: url.pathname + url.search, body });
    const route = routes[`${method} ${url.pathname}`];
    if (route === undefined) return new Response(JSON.stringify({ error: { description: 'not found', message: 'not found' } }), { status: 404 });
    if (route instanceof Response) return route;
    const payload = typeof route === 'function' ? (route as (b: string) => unknown)(body) : route;
    if (payload instanceof Response) return payload;
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch: impl as typeof fetch, calls };
}

export interface TokenOptions {
  secret?: string;
  audience?: string;
  issuer?: string;
  role?: string;
  expiresIn?: string | number;
  sub?: string;
}

export function tokenFor(user: TestUser, opts: TokenOptions = {}) {
  return new SignJWT({ email: user.email, role: opts.role ?? 'authenticated', app_metadata: { provider: 'email' } })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(opts.sub ?? user.id)
    .setAudience(opts.audience ?? 'authenticated')
    .setIssuer(opts.issuer ?? TEST_ISSUER)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(new TextEncoder().encode(opts.secret ?? TEST_JWT_SECRET));
}

/** Small fluent client: `api(app, token).get('/me')`. Paths are relative to /api/v1. */
export function api(app: Parameters<typeof request>[0], token?: string) {
  const withAuth = (t: request.Test) => (token ? t.set('Authorization', `Bearer ${token}`) : t);
  const agent = request(app);
  return {
    get: (path: string) => withAuth(agent.get(API_BASE_PATH + path)),
    post: (path: string, body?: object) => withAuth(agent.post(API_BASE_PATH + path)).send(body ?? {}),
    patch: (path: string, body?: object) => withAuth(agent.patch(API_BASE_PATH + path)).send(body ?? {}),
    put: (path: string, body?: object) => withAuth(agent.put(API_BASE_PATH + path)).send(body ?? {}),
    delete: (path: string, body?: object) => withAuth(agent.delete(API_BASE_PATH + path)).send(body ?? {}),
  };
}
