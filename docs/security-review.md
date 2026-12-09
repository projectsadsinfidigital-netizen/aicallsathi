# Security review (Phase 10b, 2026-12-09)

An internal code and configuration review before the pilot. It is **not** an external penetration test. Book one before general availability.

## Method
- `pnpm audit --prod`: **no known vulnerabilities** (2026-12-09).
- Code scan of the API for SQL built from strings, HTML output, outbound requests (SSRF), secret comparisons, logging, error responses and route guards.
- Every unauthenticated route and every Superadmin route was listed and checked. Both lists are now enforced by tests (`apps/api/tests/system.test.ts`).
- A load test (see `phase-10b-report.md`) to find availability risks.

## Findings fixed in this phase

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | **Secrets were written to request logs.** pino-http logged the full URL, the parsed query and all headers. That exposed workflow webhook tokens (`?token=`), email unsubscribe tokens, Google lead-form `google_key`, Meta `hub.verify_token`, and the `X-Api-Key` / `X-VoxLead-Token` headers. | Values of secret-looking query parameters are replaced with `[redacted]`. The parsed query copy is dropped. Key, token and signature headers are redacted. A test checks the real log output. |
| 2 | Low | **Gaps in the SSRF filter** for website verification fetches. It missed the hex form of IPv4-mapped IPv6 addresses (`::ffff:7f00:1` = 127.0.0.1), NAT64 (`64:ff9b::/96`), 6to4, Teredo, and several reserved IPv4 ranges. | Addresses are normalised first and all these ranges are blocked. Tested. |
| 3 | Medium (availability) | **Per-row permission checks in RLS** on `leads` and `contacts`. Lists, totals and reports slowed down in line with organization size. With 5,000 leads, a report took 7.4 s, and one large tenant could tie up the database. | Migration `20261209000100_rls_performance.sql` keeps the same rules but checks the caller's organizations once per query. With 5,000 leads, the lead list went from 4.7 s to 0.13 s and the report from 7.4 s to 0.12 s. The RLS tests (110) all pass. |
| 4 | Low | Operational logs grew without limit (`api_request_logs`, processed workflow events, raw website analytics). | Daily retention job (30 / 30 / 395 days, configurable), with a button to run it manually. |
| 5 | Low | Crashes could go unnoticed. | Unhandled rejections and uncaught exceptions are logged, and the process exits so it gets restarted. 5xx errors appear on Superadmin → System. |

## Checked, no issue found
- **SQL injection.** All dynamic SQL uses fixed column maps or integers validated by Zod; values are always parameterised.
- **Access control.**
  - Every `/admin/*` route requires a Superadmin. A test fails if a new admin route is added without the guard.
  - The 12 unauthenticated routes are an explicit list, tested the same way: health checks, public pricing, the demo call, the public API (key-authenticated) and the workflow webhook (token-authenticated).
- **Webhook and token checks.** Provider signatures, workflow tokens, unsubscribe tokens and API keys are compared in constant time against hashes.
- **HTML output.** The unsubscribe pages escape the address; the widget script is static.
- **Errors.** Responses never include stack traces or SQL (existing tests). Incoming request IDs are checked against a strict pattern.
- **Secrets.** No provider secrets reach the browser. Credentials are encrypted. The System page shows configuration status only, never secret values (tested).

## Open risks (accepted for the pilot, tracked)
- **DNS rebinding on website verification.** The host is resolved and checked, then resolved again by `fetch`. The impact is limited: HTTPS on port 443 only, no redirects, and only "found / HTTP status" comes back. The fix is to pin the checked IP with a custom HTTP agent.
- **Rate limiting is in memory.** That is correct for a single API instance. A Redis store is needed before running several instances.
- **Demo-call webhooks from a Twilio trial account are unsigned.** They are accepted only when the AccountSid and CallSid match (owner decision, 2026-12-05). Upgrade the Twilio account to remove this exception.
- **`GET /health` shows the integration and billing mode publicly.** The dashboard's mode badge uses it. Low sensitivity.
- **Not yet in place:**
  - Multi-factor login for Superadmins isn't enforced; turn on Supabase TOTP for staff.
  - Terms of Service and Privacy Policy still need writing.
  - Retention for calls, messages and recordings isn't configurable yet.
  - No external penetration test yet.
