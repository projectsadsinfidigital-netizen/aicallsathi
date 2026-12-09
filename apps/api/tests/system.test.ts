/**
 * Phase 10b: monitoring (Superadmin System page, metrics), data retention,
 * log redaction, SSRF filter hardening and route-security invariants.
 */
import { Writable } from 'node:stream';
import type { Database } from '@voxlead/database';
import { activateTestSubscription, createTestUser, type TestUser } from '@voxlead/database/testing';
import type { Express } from 'express';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allRoutes, API_BASE_PATH, createApp, redactUrl } from '../src/app.js';
import { createSupabaseTokenVerifier } from '../src/auth/token-verifier.js';
import { Metrics } from '../src/monitoring/metrics.js';
import { configChecks } from '../src/monitoring/readiness.js';
import { isPrivateAddress } from '../src/website/verify.js';
import { api, setupTestApp, testConfig, tokenFor } from './helpers.js';

let app: Express;
let db: Database;
let owner: TestUser;
let staff: TestUser;
let ownerT: string;
let staffT: string;
let orgId: string;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
  owner = await createTestUser(db, { email: 'owner@sys.test' });
  staff = await createTestUser(db, { email: 'staff@sys.test' });
  await db.query(`insert into public.platform_admins (user_id) values ($1)`, [staff.id]);
  [ownerT, staffT] = await Promise.all([tokenFor(owner), tokenFor(staff)]);
  orgId = (await api(app, ownerT).post('/organizations', { name: 'Sys Co', countryCode: 'IN' })).body.data.organization.id;
  await activateTestSubscription(db, orgId, 'business');
});
afterAll(() => db.close());

describe('Superadmin system status', () => {
  it('is for Superadmins only', async () => {
    expect((await api(app, ownerT).get('/admin/system')).status).toBe(403);
    expect((await api(app).get('/admin/system')).status).toBe(401);
    expect((await api(app, ownerT).post('/admin/system/retention/run')).status).toBe(403);
  });

  it('reports the instance, requests, database, backlog and readiness checks', async () => {
    await api(app, ownerT).get('/me');
    await api(app, ownerT).get('/no-such-route');
    const res = await api(app, staffT).get('/admin/system');
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.instance).toMatchObject({ nodeEnv: 'test', nodeVersion: process.version });
    expect(d.requests.total).toBeGreaterThanOrEqual(2);
    expect(d.requests.byClass['4xx']).toBeGreaterThanOrEqual(1);
    expect(d.database.ok).toBe(true);
    expect(d.database.largestTables.length).toBeGreaterThan(0);
    expect(d.backlog).toMatchObject({ activeCalls: 0, failedCalls24h: 0 });
    const byKey = Object.fromEntries(d.checks.map((c: { key: string; status: string }) => [c.key, c.status]));
    expect(byKey).toMatchObject({ environment: 'warn', encryption_key: 'fail', public_api_url: 'fail', superadmins: 'ok', plans: 'ok', rate_limit_store: 'warn' });
    // Never any secret values.
    expect(JSON.stringify(d)).not.toMatch(/test-only-jwt-secret|pglite:\/\//);
  });
});

describe('metrics', () => {
  it('counts requests by class, keeps recent 5xx without query strings, and tracks jobs', async () => {
    const m = new Metrics();
    m.recordRequest('GET', '/a', 200, 5, 'r1');
    m.recordRequest('GET', '/a', 429, 1, 'r2');
    m.recordRequest('POST', '/organizations/:orgId/leads', 500, 30, 'r3');
    const s = m.snapshot();
    expect(s.requests).toMatchObject({ total: 3, byClass: { '2xx': 1, '4xx': 1, '5xx': 1 }, rateLimited: 1 });
    expect(s.requests.latencyMs.p99).toBe(30);
    expect(s.recentErrors).toEqual([expect.objectContaining({ method: 'POST', path: '/organizations/:orgId/leads', status: 500, requestId: 'r3' })]);
    await m.track('scheduler', async () => ({ dialed: 1 }));
    await expect(m.track('scheduler', async () => Promise.reject(new Error('db down')))).rejects.toThrow('db down');
    expect(m.snapshot().jobs.scheduler).toMatchObject({ runs: 2, failures: 1, lastError: 'db down', lastResult: { dialed: 1 } });
  });
});

describe('data retention', () => {
  it('deletes only expired operational rows', async () => {
    const site = await api(app, ownerT).post(`/organizations/${orgId}/websites`, { name: 'Site', domain: 'retention.example.com' });
    expect(site.status).toBe(201);
    const websiteId = site.body.data.id;
    const old = `now() - interval '400 days'`;
    await db.query(
      `insert into public.api_request_logs (organization_id, method, path, status, duration_ms, created_at) values
         ($1, 'GET', '/old', 200, 1, now() - interval '31 days'), ($1, 'GET', '/new', 200, 1, now())`,
      [orgId],
    );
    await db.query(
      `insert into public.automation_events (organization_id, event_type, created_at, processed_at) values
         ($1, 'old.processed', ${old}, ${old}), ($1, 'old.pending', ${old}, null), ($1, 'new.processed', now(), now())`,
      [orgId],
    );
    await db.query(
      `insert into public.website_events (organization_id, website_id, event_type, visitor_id, occurred_at) values
         ($1, $2, 'page_view', 'visitor-old-1', ${old}), ($1, $2, 'page_view', 'visitor-new-1', now())`,
      [orgId, websiteId],
    );
    const audit = (await db.query<{ n: number }>(`select count(*)::int as n from public.audit_logs`)).rows[0]!.n;

    const res = await api(app, staffT).post('/admin/system/retention/run');
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toEqual({ apiRequestLogs: 1, automationEvents: 1, websiteEvents: 1 });

    expect((await db.query(`select path from public.api_request_logs where organization_id = $1`, [orgId])).rows).toEqual([{ path: '/new' }]);
    const events = (await db.query<{ event_type: string }>(`select event_type from public.automation_events where organization_id = $1 and event_type like '%.p%' order by event_type`, [orgId])).rows;
    expect(events.map((e) => e.event_type)).toEqual(['new.processed', 'old.pending']);
    expect((await db.query(`select visitor_id from public.website_events where website_id = $1`, [websiteId])).rows).toEqual([{ visitor_id: 'visitor-new-1' }]);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from public.audit_logs`)).rows[0]!.n).toBeGreaterThanOrEqual(audit);

    const status = await api(app, staffT).get('/admin/system');
    expect(status.body.data.jobs.retention).toMatchObject({ runs: 1, failures: 0, lastResult: { apiRequestLogs: 1 } });
  });
});

describe('log redaction', () => {
  it('redacts secret query parameters', () => {
    expect(redactUrl('/api/v1/webhooks/workflows/x?token=abc&lead=1')).toBe('/api/v1/webhooks/workflows/x?token=[redacted]&lead=1');
    expect(redactUrl('/a?google_key=s3cret&hub.verify_token=t&hub.challenge=c')).toBe('/a?google_key=[redacted]&hub.verify_token=[redacted]&hub.challenge=[redacted]');
    expect(redactUrl('/plain')).toBe('/plain');
  });

  it('never writes tokens, API keys or signatures to the request log', async () => {
    const lines: string[] = [];
    const sink = new Writable({ write: (chunk, _enc, cb) => (lines.push(String(chunk)), cb()) });
    const config = testConfig();
    const logged = createApp({
      config,
      db,
      verifyToken: createSupabaseTokenVerifier({ supabaseUrl: config.supabase.url, issuer: config.supabase.jwtIssuer, jwtSecret: config.supabase.jwtSecret }),
      logger: pino({ level: 'info' }, sink),
    });
    await request(logged)
      .post(`${API_BASE_PATH}/webhooks/workflows/00000000-0000-4000-8000-000000000000?token=SECRET-QUERY-TOKEN`)
      .set('X-Api-Key', 'vxk_SECRET_API_KEY')
      .set('X-VoxLead-Token', 'SECRET-HEADER-TOKEN')
      .set('Authorization', 'Bearer SECRET.BEARER.TOKEN')
      .send({});
    const out = lines.join('');
    expect(out).toContain('/webhooks/workflows/');
    expect(out).toContain('token=[redacted]');
    expect(out).not.toMatch(/SECRET-QUERY-TOKEN|vxk_SECRET_API_KEY|SECRET-HEADER-TOKEN|SECRET\.BEARER\.TOKEN/);
  });
});

describe('SSRF filter (website verification fetch)', () => {
  it('blocks private, reserved and tunnelled addresses', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.64.0.1', '198.18.0.1', '192.0.0.8', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', '2001:0:4136:e378::1', 'fd00::1', 'fe80::1', 'not-an-ip']) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) expect(isPrivateAddress(a), a).toBe(false);
  });
});

describe('route security invariants', () => {
  it('every /admin route requires a Superadmin', () => {
    const open = allRoutes.filter((r) => r.path.startsWith('/admin') && !r.superadmin).map((r) => `${r.method} ${r.path}`);
    expect(open).toEqual([]);
  });

  it('unauthenticated routes are an explicit, reviewed list', () => {
    const publicRoutes = allRoutes.filter((r) => r.auth === false).map((r) => `${r.method.toUpperCase()} ${r.path}`).sort();
    expect(publicRoutes).toEqual(
      [
        'GET /health',
        'GET /health/ready',
        'GET /public/plans',
        'GET /public/demo-call/config',
        'POST /public/demo-call',
        'POST /public/demo-call/:requestId/verify',
        'POST /public/demo-call/:requestId/resend',
        'POST /public/demo-call/:requestId/status',
        'POST /public/leads',
        'GET /public/leads',
        'GET /public/leads/:leadId',
        'POST /webhooks/workflows/:workflowId',
      ].sort(),
    );
  });
});

describe('readiness checks', () => {
  it('passes a fully configured production setup except the in-memory rate-limit store', () => {
    const base = testConfig();
    const checks = configChecks(
      {
        ...base,
        nodeEnv: 'production',
        integrationMode: 'live',
        enableApiDocs: false,
        trustProxyHops: 1,
        corsOrigins: ['https://app.voxlead.example'],
        publicAppUrl: 'https://app.voxlead.example',
        database: { ...base.database, url: 'postgres://u@db.example:5432/x', ssl: true },
        billing: { ...base.billing, mode: 'live', razorpay: { keyId: 'rzp_live_x', keySecret: 's', webhookSecret: 'w' } },
        credentialsKeyring: { current: Buffer.alloc(32) } as never,
        voice: { publicApiUrl: 'https://api.voxlead.example', maxActiveCallsPerOrg: 5 },
        demoCall: { mode: 'live' },
      },
      { schedulerEnabled: true },
    );
    expect(checks.filter((c) => c.status !== 'ok').map((c) => c.key)).toEqual(['rate_limit_store']);
  });
});
