import type { Database } from '@voxlead/database';
import { createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allRoutes, API_BASE_PATH } from '../src/app.js';
import { api, buildTestApp, setupTestApp, testConfig, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let user: TestUser;
let token: string;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  user = await createTestUser(db);
  token = await tokenFor(user);
});
afterAll(() => db.close());

describe('HTTP hardening', () => {
  it('sets secure headers and hides the framework', async () => {
    const res = await api(app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('allows configured CORS origins only', async () => {
    const ok = await api(app).get('/health').set('Origin', 'http://app.test');
    expect(ok.headers['access-control-allow-origin']).toBe('http://app.test');
    const bad = await api(app).get('/health').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('echoes safe request ids and replaces unsafe ones', async () => {
    const good = await api(app).get('/health').set('X-Request-Id', 'client-req-12345');
    expect(good.headers['x-request-id']).toBe('client-req-12345');
    const bad = await api(app).get('/health').set('X-Request-Id', '<script>alert(1)</script>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await request(app)
      .post(`${API_BASE_PATH}/organizations`)
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send('{"name": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns 413 for oversized bodies', async () => {
    const res = await api(app, token).post('/organizations', { name: 'x'.repeat(200_000) });
    expect(res.status).toBe(413);
  });

  it('returns a structured 404 for unknown routes', async () => {
    const res = await api(app, token).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'ROUTE_NOT_FOUND' });
    expect(res.body.error.requestId).toBeDefined();
  });

  it('does not leak internal error details', async () => {
    const failingDb: Database = {
      query: async () => {
        throw new Error('connect ECONNRESET postgres://admin:SuperSecretPw@db.internal:5432');
      },
      transaction: async () => {
        throw new Error('connect ECONNRESET postgres://admin:SuperSecretPw@db.internal:5432');
      },
      close: async () => undefined,
    };
    const broken = buildTestApp(failingDb);
    const res = await api(broken, token).get('/me');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/SuperSecretPw|postgres:|ECONNRESET|stack/);

    const ready = await api(broken).get('/health/ready');
    expect(ready.status).toBe(503);
  });

  it('rate-limits sensitive endpoints', async () => {
    const limited = buildTestApp(db, {
      rateLimit: { ...testConfig().rateLimit, sensitiveMax: 2 },
    });
    const body = { token: 'A'.repeat(43) };
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await api(limited, token).post('/invitations/accept', body)).status);
    expect(statuses).toEqual([404, 404, 429]);
    const res = await api(limited, token).post('/invitations/accept', body);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('OpenAPI', () => {
  it('documents every registered route', async () => {
    const res = await request(app).get(`${API_BASE_PATH}/openapi.json`);
    expect(res.status).toBe(200);
    const paths = res.body.paths as Record<string, Record<string, unknown>>;
    for (const r of allRoutes) {
      const p = API_BASE_PATH + r.path.replace(/:([A-Za-z]+)/g, '{$1}');
      expect(paths[p]?.[r.method], `${r.method.toUpperCase()} ${p}`).toBeDefined();
    }
    expect(res.body.paths[`${API_BASE_PATH}/organizations`].post.requestBody).toBeDefined();
  });

  it('is disabled in production unless explicitly enabled', async () => {
    const prod = buildTestApp(db, { nodeEnv: 'production', enableApiDocs: false });
    expect((await request(prod).get(`${API_BASE_PATH}/openapi.json`)).status).toBe(404);
  });
});
