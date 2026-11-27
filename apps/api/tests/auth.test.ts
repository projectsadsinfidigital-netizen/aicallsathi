import type { Database } from '@voxlead/database';
import { createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toClaims } from '../src/auth/token-verifier.js';
import { api, setupTestApp, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let user: TestUser;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  user = await createTestUser(db, { email: 'auth-user@example.test', fullName: 'Auth User' });
});
afterAll(() => db.close());

describe('health', () => {
  it('liveness is public', async () => {
    const res = await api(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ok', integrationMode: 'mock' });
  });
  it('readiness checks the database', async () => {
    const res = await api(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.data.database).toBe('ok');
  });
});

describe('authentication', () => {
  it('rejects requests without a token', async () => {
    const res = await api(app).get('/me');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(res.body.error.code).toBe('NOT_AUTHENTICATED');
  });

  it('rejects malformed Authorization headers', async () => {
    const res = await api(app).get('/me').set('Authorization', 'Basic abc');
    expect(res.status).toBe(401);
  });

  const badTokens: Array<[string, () => Promise<string>]> = [
    ['wrong signature', () => tokenFor(user, { secret: 'another-secret-that-is-at-least-32-chars!!' })],
    ['expired', () => tokenFor(user, { expiresIn: Math.floor(Date.now() / 1000) - 120 })],
    ['wrong audience', () => tokenFor(user, { audience: 'something-else' })],
    ['wrong issuer', () => tokenFor(user, { issuer: 'https://evil.example/auth/v1' })],
    ['anon role', () => tokenFor(user, { role: 'anon' })],
    ['service_role', () => tokenFor(user, { role: 'service_role' })],
    ['non-uuid subject', () => tokenFor(user, { sub: 'not-a-uuid' })],
  ];
  it.each(badTokens)('rejects a token with %s', async (_name, make) => {
    const res = await api(app, await make()).get('/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('rejects unsigned (alg=none) tokens', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: user.id, role: 'authenticated', aud: 'authenticated', exp: Date.now() / 1000 + 3600 }),
    ).toString('base64url');
    const res = await api(app, `${header}.${payload}.`).get('/me');
    expect(res.status).toBe(401);
  });

  it('rejects asymmetric tokens when the JWKS cannot be reached', async () => {
    const { generateKeyPair } = await import('jose');
    const { privateKey } = await generateKeyPair('ES256');
    const token = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'unknown' })
      .setSubject(user.id)
      .setAudience('authenticated')
      .setIssuer('http://supabase.test/auth/v1')
      .setExpirationTime('1h')
      .sign(privateKey);
    const res = await api(app, token).get('/me');
    expect(res.status).toBe(401);
  });

  it('returns the profile for a valid token', async () => {
    const res = await api(app, await tokenFor(user)).get('/me');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      profile: { id: user.id, email: 'auth-user@example.test', fullName: 'Auth User', timezone: 'UTC' },
      memberships: [],
      isSuperadmin: false,
    });
  });

  it('reports superadmin status from platform_admins', async () => {
    const admin = await createTestUser(db);
    await db.query(`insert into public.platform_admins (user_id) values ($1)`, [admin.id]);
    const res = await api(app, await tokenFor(admin)).get('/me');
    expect(res.body.data.isSuperadmin).toBe(true);
  });
});

describe('toClaims', () => {
  it('forwards only a minimal, normalized claim set to Postgres', () => {
    const claims = toClaims({
      sub: '6f1c1f39-5e0b-4a43-9d32-3f6a1b0f6b11',
      role: 'authenticated',
      email: 'MiXed@Example.test',
      aud: 'authenticated',
      app_metadata: { roles: ['superadmin'] },
      user_metadata: { is_admin: true },
    });
    expect(claims).toEqual({
      sub: '6f1c1f39-5e0b-4a43-9d32-3f6a1b0f6b11',
      role: 'authenticated',
      email: 'mixed@example.test',
      aud: 'authenticated',
    });
  });
});

describe('profile', () => {
  it('updates own profile', async () => {
    const res = await api(app, await tokenFor(user)).patch('/me', { fullName: 'Renamed', timezone: 'Asia/Kolkata' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ fullName: 'Renamed', timezone: 'Asia/Kolkata' });
  });

  it('validates profile input', async () => {
    const res = await api(app, await tokenFor(user)).patch('/me', { timezone: 'Nowhere/Atlantis' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details[0].path).toBe('timezone');
  });

  it('ignores attempts to change protected fields', async () => {
    const res = await api(app, await tokenFor(user)).patch('/me', { fullName: 'Ok', email: 'hijack@evil.test', id: 'x' });
    expect(res.status).toBe(200);
    expect(res.body.data.email).toBe('auth-user@example.test');
  });
});
