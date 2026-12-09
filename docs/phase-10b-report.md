# Phase 10b report: Security review, monitoring, load testing, pilot readiness

Status: complete, awaiting review. New migration `20261209000100_rls_performance.sql` is **not yet applied to the cloud database** (needs your approval).

## What was built

### Security review (`docs/security-review.md`)
- `pnpm audit --prod`: no known vulnerabilities. Code scan for injection, SSRF, HTML output, secret handling, logging and route guards.
- **Fixed: secrets in request logs.**
  - Workflow webhook tokens, unsubscribe tokens, `google_key`, Meta verify tokens and the `X-Api-Key` / `X-VoxLead-Token` headers were written to the logs.
  - Query values are now redacted, the parsed query is no longer logged, and key, token and signature headers are redacted.
- **Fixed: SSRF filter gaps.** Hex IPv4-mapped IPv6, NAT64, 6to4, Teredo and reserved IPv4 ranges are now blocked.
- **New invariant tests.**
  - Every `/admin` route needs a Superadmin.
  - Unauthenticated routes are a fixed, reviewed list, so adding a public route makes a test fail until it is reviewed.

### Monitoring
- **Superadmin → System** (`GET /admin/system`, `/admin/system`):
  - API instance: version, uptime, memory.
  - Requests by status class, rate-limited count, p50 / p95 / p99 latency, last 25 server errors (route pattern + request ID; no query strings).
  - Scheduler and retention jobs: runs, failures, last error and result.
  - Database: up, latency, size, largest tables.
  - Work backlog: waiting or stale workflow events, overdue or failed workflow runs, active and failed calls, failed messages.
  - **Pilot-readiness checks.** Secrets are never shown; this is tested.
- Readiness problems are logged at startup (`readiness: …`; `error` level for failures in production).
- Unhandled promise rejections are logged. An uncaught exception is logged as fatal and the process exits so the process manager restarts it.
- `APP_VERSION` is shown on the System page.

### Data retention
- Daily job inside the scheduler, plus **Run retention now** (Superadmin).
- It deletes:
  - public API request logs older than 30 days
  - processed workflow events older than 30 days
  - raw website analytics older than 395 days
- All three periods are configurable. Deletes run in batches.
- Audit, consent, payment, call, message, lead and demo-consent records are never deleted.

### Load testing (`pnpm --filter @voxlead/api load-test`)
- **In-process mode (default, safe):** runs the real API on PGlite with N seeded leads (`--leads`, default 2,000), `--concurrency`, `--duration`.
- **`--url` mode:** read-only GET requests against a staging API with a real token. You run this yourself; it was not run here.
- **Finding:**
  - The `leads` and `contacts` RLS policies checked permissions once per row, so lists, totals and reports grew linearly with organization size.
  - Migration `20261209000100_rls_performance.sql` keeps exactly the same rules but checks the user's organizations once per query.

Results at 5,000 leads, one request at a time (PGlite, this machine):

| Endpoint | Before | After |
|---|---|---|
| Lead list (page of 25 + total) | 4,665 ms | 132 ms (p50) |
| Reports (30 days) | 7,369 ms | 117 ms (p50) |
| `GET /me` | 18 ms | 17 ms |

With 10 concurrent requests after the fix (5,000 leads), throughput was:
- `/health`: 163 req/s
- `/me`: 34 req/s
- lead writes: 16 req/s
- lead list: 5 req/s
- reports: 7 req/s

There were 0 errors. PGlite is one connection sharing a CPU with the load generator, so treat these as relative figures and regression checks, not production capacity. Run `--url` against staging before the pilot.

### Pilot readiness
- `docs/pilot-checklist.md`: infrastructure, billing, legal, security, pilot scope, go/no-go.
- `docs/operations.md`: what to monitor and when to alert, retention, backups, incident runbook, scaling notes.
- `.env.example`: `APP_VERSION`, `RETENTION_*`.

## Verification (all executed)
- `pnpm typecheck` passes.
- `pnpm test:db` 110/110. This includes the RLS visibility tests: agents see only their assigned leads and contacts, and tenant isolation holds with the rewritten policies.
- `pnpm test:api` 292/292. New `tests/system.test.ts` (10 tests):
  - System page access and contents, with no secrets in the response
  - metrics
  - retention (deletes only expired rows; audit untouched)
  - redaction checked on real log output
  - SSRF address cases
  - route invariants
  - readiness checks for a correct production configuration
- `pnpm test:web` 97/97, including the new `admin-system.test.tsx`.
- Load test run in-process as above.
- Not run:
  - `pnpm test:e2e`
  - a manual browser check of the System page
  - `--url` load test against a real deployment
  - an external penetration test

## Not done / limits
- DNS-rebinding hardening for website verification (low impact, documented).
- The rate-limit store is still in memory (one API instance).
- Other tables still use per-row permission checks in RLS. They were not hot in the load test; `leads` and `contacts` dominate.
- No retention settings for calls, messages or recordings.
- Metrics are per instance and reset on restart; no external metrics or alerting service is wired in (use the uptime-monitor and logs guidance).
- Owner and legal items in the checklist: ToS / Privacy Policy, Superadmin MFA, sales email, live billing test, backup restore test.

## Next steps
1. Review.
2. Approve pushing `20261209000100_rls_performance.sql` to the cloud database (dry-run first).
3. Commit.
4. Work through `docs/pilot-checklist.md`.
