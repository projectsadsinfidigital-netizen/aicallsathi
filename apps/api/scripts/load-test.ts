/**
 * VoxLead API load test.
 *
 * In-process (default, safe): boots the API on an in-memory PGlite database, seeds
 * an organization with leads, then drives each scenario at a fixed concurrency.
 * PGlite is single-connection and shares this process's CPU with the load
 * generator, so results show relative cost per endpoint and regressions, not
 * production capacity.
 *
 *   pnpm --filter @voxlead/api load-test [--duration 10] [--concurrency 20]
 *
 * Remote (staging only): READ-ONLY GET requests against a running API with a real
 * user token. Never point this at production during business hours.
 *
 *   pnpm --filter @voxlead/api load-test --url https://staging-api.example.com --token <JWT> --org <orgId>
 */
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { activateTestSubscription, createTestDatabase, createTestUser } from '@voxlead/database/testing';
import { API_BASE_PATH } from '../src/app.js';
import { buildTestApp, tokenFor } from '../tests/helpers.js';

const { values: args } = parseArgs({
  options: {
    duration: { type: 'string', default: '10' },
    concurrency: { type: 'string', default: '20' },
    url: { type: 'string' },
    token: { type: 'string' },
    org: { type: 'string' },
    leads: { type: 'string', default: '2000' },
  },
});
const DURATION_MS = Number(args.duration) * 1000;
const CONCURRENCY = Number(args.concurrency);

interface Scenario {
  name: string;
  method: 'GET' | 'POST';
  path: () => string;
  body?: () => unknown;
  auth: boolean;
}

interface Result {
  name: string;
  requests: number;
  rps: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  errors: number;
  statuses: string;
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! : 0);

async function run(base: string, token: string | undefined, s: Scenario): Promise<Result> {
  const latencies: number[] = [];
  const statuses = new Map<number, number>();
  let errors = 0;
  const deadline = Date.now() + DURATION_MS;
  const worker = async () => {
    while (Date.now() < deadline) {
      const started = performance.now();
      try {
        const res = await fetch(base + s.path(), {
          method: s.method,
          headers: { 'Content-Type': 'application/json', ...(s.auth && token ? { Authorization: `Bearer ${token}` } : {}) },
          body: s.body ? JSON.stringify(s.body()) : undefined,
        });
        await res.arrayBuffer();
        statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
        if (res.status >= 400) errors++;
      } catch {
        errors++;
        statuses.set(0, (statuses.get(0) ?? 0) + 1);
      }
      latencies.push(performance.now() - started);
    }
  };
  const t0 = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const elapsed = (Date.now() - t0) / 1000;
  const sorted = latencies.sort((a, b) => a - b);
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    name: s.name,
    requests: sorted.length,
    rps: r1(sorted.length / elapsed),
    p50: r1(pct(sorted, 50)),
    p95: r1(pct(sorted, 95)),
    p99: r1(pct(sorted, 99)),
    max: r1(sorted.at(-1) ?? 0),
    errors,
    statuses: [...statuses].map(([k, v]) => `${k}:${v}`).join(' '),
  };
}

async function main() {
  let base: string;
  let token: string | undefined;
  let orgId: string;
  let close = async () => {};
  const remote = !!args.url;

  if (remote) {
    if (!args.token || !args.org) throw new Error('--url needs --token and --org');
    base = args.url!.replace(/\/+$/, '') + API_BASE_PATH;
    token = args.token;
    orgId = args.org!;
  } else {
    console.log('Booting the API on in-memory PGlite and seeding data...');
    const { db } = await createTestDatabase();
    const app = buildTestApp(db);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_BASE_PATH}`;
    const user = await createTestUser(db, { email: 'load@voxlead.test' });
    token = await tokenFor(user, { expiresIn: '2h' });
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const org = await (await fetch(`${base}/organizations`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Load Co', countryCode: 'IN' }) })).json();
    orgId = org.data.organization.id;
    await activateTestSubscription(db, orgId, 'business');
    for (let i = 0; i < 50; i++) {
      await fetch(`${base}/organizations/${orgId}/crm/leads`, { method: 'POST', headers: auth, body: JSON.stringify({ contact: { firstName: `Seed${i}`, phone: `+9198${String(10000000 + i)}` } }) });
    }
    // Bulk rows (direct SQL) so list/report queries run at a realistic volume.
    const extra = Math.max(0, Number(args.leads) - 50);
    if (extra) {
      await db.query(
        `with c as (
           insert into public.contacts (organization_id, first_name, phone)
           select $1, 'Bulk' || g, '+9196' || lpad(g::text, 8, '0') from generate_series(1, $2) g returning id)
         insert into public.leads (organization_id, contact_id, stage_id, source_id)
         select $1, c.id, l.stage_id, l.source_id from c, (select stage_id, source_id from public.leads where organization_id = $1 limit 1) l`,
        [orgId, extra],
      );
    }
    // Planner statistics, as autovacuum would collect them on a real database.
    await db.query('analyze');
    console.log(`Seeded ${Math.max(50, Number(args.leads))} leads.`);
    close = async () => {
      server.closeAllConnections();
      server.close();
    };
  }

  let n = 0;
  const scenarios: Scenario[] = [
    { name: 'GET /health (no auth, no DB)', method: 'GET', path: () => '/health', auth: false },
    { name: 'GET /health/ready (DB ping)', method: 'GET', path: () => '/health/ready', auth: false },
    { name: 'GET /public/plans', method: 'GET', path: () => '/public/plans', auth: false },
    { name: 'GET /me', method: 'GET', path: () => '/me', auth: true },
    { name: 'GET leads (page of 25)', method: 'GET', path: () => `/organizations/${orgId}/crm/leads?pageSize=25`, auth: true },
    { name: 'GET reports (30 days)', method: 'GET', path: () => `/organizations/${orgId}/reports?days=30`, auth: true },
  ];
  if (!remote) {
    scenarios.push({
      name: 'POST lead (write)',
      method: 'POST',
      path: () => `/organizations/${orgId}/crm/leads`,
      body: () => ({ contact: { firstName: `Load${n}`, phone: `+9197${String(10000000 + n++)}` } }),
      auth: true,
    });
  }

  console.log(`\n${remote ? 'REMOTE (read-only)' : 'In-process (PGlite)'} · ${CONCURRENCY} concurrent · ${DURATION_MS / 1000}s per scenario\n`);
  const results: Result[] = [];
  for (const s of scenarios) {
    const r = await run(base, token, s);
    results.push(r);
    console.log(`  ${r.name.padEnd(30)} ${String(r.requests).padStart(6)} req  ${String(r.rps).padStart(7)} req/s  p50 ${r.p50}ms  p95 ${r.p95}ms  p99 ${r.p99}ms  errors ${r.errors}`);
  }
  console.log('\n' + JSON.stringify({ mode: remote ? 'remote' : 'in-process', concurrency: CONCURRENCY, durationSeconds: DURATION_MS / 1000, results }, null, 2));
  await close();
  process.exit(results.some((r) => r.errors > 0) ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
