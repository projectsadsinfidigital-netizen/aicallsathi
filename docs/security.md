# Security model (Phase 1)

## Tenant isolation — two independent layers

1. **Postgres Row Level Security** on every table in `public` (a test fails if any table lacks it).
   User requests run as `authenticated` with the caller's JWT claims, exactly like Supabase PostgREST.
2. **API middleware**: membership lookup per organization route, permission checks, suspended-org
   write blocking. A non-member receives `404 ORGANIZATION_NOT_FOUND` (no existence oracle).

Either layer alone blocks cross-tenant access; tests verify both
(`packages/database/tests/tenant-isolation.test.ts`, `apps/api/tests/tenant-isolation.api.test.ts`),
including IDOR attempts (own org id + another tenant's member/invitation ids).

## Privileges

- Migrations start from `revoke all … from anon, authenticated` (Supabase grants broad defaults),
  then grant the minimum, column-level for updates:
  - `organizations`: update only `name, country_code, default_timezone, logo_url` (status, slug,
    ownership mode, suspension fields are not writable by users).
  - `organization_members`: update only `role_id, status`; no insert (memberships come only from
    `create_organization` / `accept_invitation`).
  - `invitations`: insert only; revocation via RPC; tokens stored as SHA-256 hashes.
  - `audit_logs`: select only; written by SECURITY DEFINER triggers.
- `anon` has **no** table privileges and cannot execute any VoxLead function (tested).
- All SECURITY DEFINER functions pin `search_path = ''` (tested) and perform their own authorization.
- BEFORE-INSERT triggers authorize first, because they run before RLS `WITH CHECK`.

## Authentication

- Supabase Auth: email + password, email confirmation required, password policy ≥ 10 chars with
  upper/lowercase and digits (`supabase/config.toml`), refresh-token rotation, secure password change.
- API accepts only `role=authenticated` tokens with `aud=authenticated`, the configured issuer and a
  valid signature (HS256 secret or JWKS for ES256/RS256). `alg=none`, anon and service-role tokens
  are rejected (tested). Only a minimal claim set is forwarded to Postgres.
- Invitation acceptance requires the caller's **confirmed** account email to match the invitation.
- Post-login redirects accept only same-app relative paths (no open redirects).
- Sessions: sign out (local) and "sign out of all devices" (global token revocation).

## API hardening

- `helmet` secure headers, `x-powered-by` disabled, strict CORS allowlist, no cookies
  (bearer tokens ⇒ CSRF is not applicable to the API).
- Rate limits: global (300/min/IP) and sensitive (20/min/IP: invitation create/preview/accept,
  org deletion). In-memory store — switch to Redis store before running multiple API instances.
- 100 kB JSON body limit; Zod validation of every body/query; malformed ids → 404.
- Errors never include stack traces, SQL or driver messages (tested); 5xx are logged with request id.
- Authorization headers and cookies are redacted from logs. Invitation tokens are never logged.

## Audit logging

Organization create/update/suspend/delete, member add/role change/status change/remove/leave,
invitation create/accept/revoke/expire and profile changes are recorded by database triggers with
actor, request id, IP and user agent. Logs are append-only for users.

## Secrets

- Only public values reach the browser (`VITE_SUPABASE_URL`, anon/publishable key, API URL).
  The dashboard refuses to start if a service-role key is configured as the anon key.
- `.env` is git-ignored; `.env.example` contains no secrets.
- Provider credentials (Phase 5) will be encrypted server-side and never returned to clients.

## Inbound webhooks and API keys (Phase 8)

- Every provider webhook is verified with the customer's own secret for the account in the URL, before
  anything is stored: Meta `X-Hub-Signature-256` (HMAC-SHA256 with the app secret) and verify token,
  Google `google_key`, Twilio `X-Twilio-Signature`. Comparisons are constant-time. Failures return 403.
- Public API keys (`vxk_…`) are stored only as SHA-256 hashes, are scoped (`leads:read`, `leads:write`),
  revocable and optionally expiring, and need the `api_access` plan feature. Per-key rate limit (in memory).
- Email unsubscribe links carry a random per-message token (only its hash is stored); the GET page asks
  for confirmation so link scanners cannot unsubscribe people; POST supports RFC 8058 one-click.

## Compliance

VoxLead will provide configurable controls (consent records per channel, suppression/DND, calling
windows, AI and recording disclosures). VoxLead does **not** guarantee legal compliance; customers
must obtain appropriate legal and provider review before production communications.

## Logging and retention (Phase 10b)

- Request logs never contain Authorization headers, cookies, API keys, webhook tokens or signatures: secret-looking
  query values are replaced with `[redacted]` and the parsed query is not logged (tested on real log output).
- A daily retention job deletes expired operational rows (API request log, processed workflow events, raw website
  analytics); audit, consent, payment, call and message records are never deleted. See `operations.md`.
- Phase 10b review findings and open risks: `security-review.md`.

## Known gaps (tracked)

- Rate-limit store is per-process (Redis store needed when scaling out).
- No MFA enforcement yet (Supabase supports TOTP; to be exposed in settings).
- Retention for calls, messages and recordings is not configurable yet.
- Terms of Service / Privacy Policy documents referenced at sign-up still need to be written.
- Website verification fetch: DNS rebinding between the address check and the fetch (low impact; see `security-review.md`).
