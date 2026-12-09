# Operations: monitoring, retention, incidents

## What to watch

| Signal | Where | Alert when |
|---|---|---|
| API is up | `GET /api/v1/health` (no DB) | Not 200 for 2 minutes. Point an external uptime monitor at it (UptimeRobot, Better Stack and similar). |
| API can reach the DB | `GET /api/v1/health/ready` | 503 for 2 minutes. |
| Server errors | Superadmin → System, "Recent server errors". Logs: level `error`, message `request failed`, with `requestId`. | Any steady stream. Use the request ID to find the full log entry. |
| Scheduler | System → Background jobs → Automation scheduler | Last run older than 2 minutes, or the failure count rising. Log message: `scheduler tick failed`. |
| Workflow backlog | System → "Workflow events waiting" / "Overdue workflow runs" | Stale events or overdue runs above 0 for more than 10 minutes. |
| Failed calls / messages (24 h) | System | A sudden jump. Usually a customer's provider account (credit, credentials). Check the Integrations page for that organization. |
| Latency | System → p50 / p95 / p99 | p95 above 1 s. |
| Database size | System → "Largest tables" and the Supabase dashboard | Approaching the plan limit. |
| Readiness | System → "Pilot readiness". Also logged at startup with the `readiness:` prefix. | Any `Fix`. |

Logs are JSON from pino on stdout; ship them to your host's log service. They never contain Authorization headers, cookies, API keys, webhook tokens or signatures (tested).

Request counts and latency on the System page belong to the API instance that answered and reset on restart. Use your host's metrics for long-term history.

## Data retention
A daily job runs inside the scheduler (the first run is on the first tick after start). You can also run it from System → "Run retention now".

| Data | Kept | Setting |
|---|---|---|
| Public API request log | 30 days | `RETENTION_API_REQUEST_LOG_DAYS` |
| Processed workflow trigger events | 30 days | `RETENTION_AUTOMATION_EVENT_DAYS` |
| Raw website analytics events | 395 days | `RETENTION_WEBSITE_EVENT_DAYS` (minimum 30) |

The job never deletes these, by design:
- Audit logs, consent and compliance events, payment and subscription events
- Calls, messages, leads, demo-call consent records

It deletes in batches of 5,000 (up to 100,000 rows per table per run).

## Backups
- Use a Supabase plan with **daily backups**, and **Point-in-Time Recovery** for production.
- Restore into a staging project before the pilot starts, to prove backups work.
- `CREDENTIALS_ENCRYPTION_KEY` is not in the database. **Store it in a password manager.** Without it, every stored provider credential is unreadable after a restore.

## Incident runbook
- **The database can't be reached** (`/health/ready` returns 503, errors mention `DATABASE_UNAVAILABLE`):
  - Check the Supabase status page and project health.
  - The API recovers by itself when the database comes back; restart it if the connection pool stays stuck.
- **Scheduler failures:**
  - Read `lastError` on the System page.
  - Campaigns and workflows resume by themselves once the cause is fixed, because work is claimed with row locks and nothing is lost.
  - To stop all dialing immediately, set `SCHEDULER_ENABLED=false` and restart. Customers' running campaigns stay "running" but place no calls.
- **One organization is misbehaving** (spam, abuse, runaway campaign): Superadmin → Organizations → Suspend. Features stop at once; members keep read access and support.
- **A credential may have leaked:**
  - If it's a customer's provider credential, ask the customer to rotate it at the provider, then reconnect.
  - If it's `CREDENTIALS_ENCRYPTION_KEY`: set the new key, move the old one to `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS`, restart, and have customers reconnect their integrations.
- **Payment webhooks are failing:**
  - Check the provider's webhook dashboard for delivery errors (usually a wrong `*_WEBHOOK_SECRET` or URL).
  - Fix it, then replay the failed events from the provider. Processing is idempotent.

## Scaling notes
- One API instance is supported today. Before adding a second, move the rate-limit store to Redis. The scheduler is already safe on several instances (row locks with `SKIP LOCKED`).
- Load test: `pnpm --filter @voxlead/api load-test` runs in-process on PGlite and is safe. `--url` mode sends read-only requests to a staging API. See `phase-10b-report.md` for the baseline.
