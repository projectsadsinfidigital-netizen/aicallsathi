# Phase 5 completion report — Customer-owned Integration Manager

Date: 2026-11-27 · Status: **complete, awaiting review.** Phase 6 has not been started.

## 1. What was built

**Database** (`supabase/migrations/20261127000700_integrations.sql`)
- `provider_accounts` (connection, environment, status, non-secret config, masked hints, capabilities, last test/error),
  `provider_credentials` (encrypted secrets — **no grants or policies for customers at all**), `phone_numbers`,
  `integration_events` (history + errors, mirrored into the audit log).
- `account_ownership_mode` is `customer_owned` and enforced by a check constraint (`platform_managed` reserved).
- Permissions: `integrations.read` (owner, admin, manager), `integrations.manage` (owner, admin).

**Security**
- AES-256-GCM encryption in the API with `CREDENTIALS_ENCRYPTION_KEY` (never in the database). Ciphertext is bound
  to its organization + account (AAD), so it can't be copied to another tenant. Key rotation via
  `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS`; key versions are fingerprints, so order never matters.
- Secrets are never returned (only hints like `••••cdef`); secret fields can't be smuggled into visible config.
- Environment per account: mock / sandbox / live, chosen explicitly. The server's `VOXLEAD_INTEGRATION_MODE` is a
  ceiling (mock → simulator only). Live additionally needs an explicit "real traffic, real charges" confirmation.
- Fixed provider hosts (no user-supplied URLs → no SSRF). 10 s timeouts. Provider errors shown without secrets.
- Disconnect permanently deletes stored credentials.

**Providers** (adapters built only from official docs checked on 2026-11-27)
| Provider | Connection test | Numbers |
|---|---|---|
| VoxLead Simulator (mock) | always passes, no network | 2 fictional +1 555-01xx numbers |
| Twilio | `GET /2010-04-01/Accounts/{sid}.json` (status, Trial/Full) | synced from `IncomingPhoneNumbers.json` |
| Plivo | `GET /v1/Account/{auth_id}/` (developer/standard) | synced from `/Number/` (list key undocumented → parsed defensively) |
| Exotel | read-only `GET /v1/Accounts/{sid}/Calls.json` on Mumbai or Singapore cluster | added manually (list endpoint not verified) |
| Sarvam AI | empty `POST /translate` — invalid keys get 403 `invalid_api_key_error`, valid keys a validation error (no work done) | n/a (AI voice, not phone lines) |
| WhatsApp Cloud, Meta lead ads, Google Ads leads, SMS, Email | shown as "Phase 8" | — |

**API** `/organizations/:orgId/integrations`: catalog, list, detail, connect (+test), test, update settings,
rotate credentials, disconnect, reconnect, add/remove numbers.

**Dashboard** — Integrations page: connected accounts (status, environment, masked credentials, capabilities,
numbers, activity/errors, test, rotate, disconnect, reconnect), catalog by category with connect dialog
(password fields, environment choice, live confirmation, where-to-find-credentials help, provider notes).

## 2. Test results (executed 2026-11-27)

| Suite | Result |
|---|---|
| `pnpm test:db` | **110 / 110 passed** |
| `pnpm test:api` (incl. 16 integration tests: encryption, environments, each provider, rotation, disconnect, permissions) | **197 / 197 passed** |
| `pnpm test:web` (incl. 3 integrations page tests) | **49 / 49 passed** |
| agent-engine / validation / worker / voice-service | **17 / 18 / 4 / 2 passed** |
| `pnpm test:e2e` | **16 / 16 passed** |
| `pnpm typecheck`; builds of api, worker, dashboard | **passed** |
| Secret scan of the dashboard bundle | no secrets (only the service-role guard and a variable name in a warning) |

Total: **397 Vitest tests + 16 Playwright runs, all passing.** Provider tests use the real adapters against a
stubbed network shaped like the documented APIs — **no real provider account has been contacted yet.**

## 3. To try real (sandbox) connections
1. Your local `.env` now has a generated `CREDENTIALS_ENCRYPTION_KEY` (keep it; back it up for production).
2. Set `VOXLEAD_INTEGRATION_MODE=sandbox` in `.env` and restart `pnpm dev`.
3. Create free trial accounts **in your own name** (e.g. Twilio trial, Plivo developer, Sarvam) and connect them.

## 4. Known limitations
- Calls, messages and usage reporting arrive in Phase 6 (voice) and Phase 8 (messaging); integrations only store,
  test and describe connections now.
- OAuth flows (Meta, Google, WhatsApp onboarding) are Phase 8.
- Exotel number listing and a free Sarvam key check aren't documented; handled as described above.
- Production should keep the encryption key in a secrets manager; rotating it requires re-saving credentials.
- **Migration not applied to the cloud database yet** (needs approval).
