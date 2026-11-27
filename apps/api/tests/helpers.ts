import type { Database } from '@voxlead/database';
import { createTestDatabase, type TestUser } from '@voxlead/database/testing';
import { SignJWT } from 'jose';
import { pino } from 'pino';
import request from 'supertest';
import { API_BASE_PATH, createApp } from '../src/app.js';
import { createSupabaseTokenVerifier } from '../src/auth/token-verifier.js';
import { loadConfig, type ApiConfig } from '../src/config.js';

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

export function buildTestApp(db: Database, overrides: Partial<ApiConfig> = {}) {
  const config = testConfig(overrides);
  const verifyToken = createSupabaseTokenVerifier({
    supabaseUrl: config.supabase.url,
    issuer: config.supabase.jwtIssuer,
    jwtSecret: config.supabase.jwtSecret,
  });
  return createApp({ config, db, verifyToken, logger: pino({ level: 'silent' }) });
}

export async function setupTestApp(overrides: Partial<ApiConfig> = {}) {
  const { db } = await createTestDatabase();
  const app = buildTestApp(db, overrides);
  return { app, db };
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
    delete: (path: string, body?: object) => withAuth(agent.delete(API_BASE_PATH + path)).send(body ?? {}),
  };
}
