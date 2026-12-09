# Pilot readiness checklist

Superadmin → System → "Pilot readiness" checks most configuration items automatically, and the same results are logged at startup. This list adds the items code cannot check.

## 1. Infrastructure (VoxLead)
- [ ] Production API deployed with `NODE_ENV=production` (Render + Vercel on aicallsathi.com — see [deployment.md](deployment.md)). Startup refuses mock integrations, mock billing and a missing encryption key.
- [ ] HTTPS for the API and dashboard. `TRUST_PROXY_HOPS` set to the number of proxies in front of the API.
- [ ] `PUBLIC_API_URL` = `https://api.aicallsathi.com` (also check Superadmin → Platform settings, which overrides it) (needed for provider webhooks, the website embed snippet and unsubscribe links).
- [ ] `PUBLIC_APP_URL` and `CORS_ORIGINS` = the dashboard's HTTPS address only.
- [ ] `DATABASE_SSL=true` (with `DATABASE_SSL_CA_FILE` for Supabase).
- [ ] `CREDENTIALS_ENCRYPTION_KEY` generated once and stored in a password manager.
- [ ] `ENABLE_API_DOCS` off unless customers need the public API docs.
- [ ] `APP_VERSION` set by the deploy (git commit or tag).
- [ ] All migrations pushed to the production database, including `20261209000100_rls_performance.sql`.
- [ ] Supabase: daily backups or PITR on, **a restore tested**, and email confirmation and password policy as in `supabase/config.toml`.
- [ ] External uptime monitor on `/api/v1/health` and `/api/v1/health/ready`. Logs shipped to a log service. See `operations.md`.
- [ ] Exactly one API instance (the rate-limit store is in memory).

## 2. Billing (VoxLead's own Razorpay / Stripe accounts)
- [ ] `BILLING_MODE=live` with live keys and webhook secrets, and webhooks configured at the provider.
- [ ] One real end-to-end payment (and refund) done in live mode by staff.
- [ ] Public plans and prices checked in Superadmin → Plans & pricing; a mailbox exists for the "Contact sales" address `sales@aicallsathi.com` (no MX records on the domain yet).

## 3. Legal and compliance (owner and counsel)
- [ ] Terms of Service and Privacy Policy published and linked from sign-up.
- [ ] Data processing agreement for business customers.
- [ ] India: customers know they need their own DLT registration (SMS), DND/NCPR scrubbing and calling-hour rules. VoxLead provides controls but does not guarantee compliance.
- [ ] Recording and AI-disclosure wording reviewed.

## 4. Security
- [ ] TOTP multi-factor login on for every Superadmin account.
- [ ] Superadmin list reviewed: platform staff only.
- [ ] Twilio demo account upgraded from trial, so the unsigned-webhook exception is no longer used.
- [ ] Open risks in `security-review.md` accepted by the owner.

## 5. Pilot scope and support
- [ ] 3–5 pilot organizations, each with a named contact, on a pilot plan.
- [ ] Each customer connects **their own** provider accounts (Twilio, WhatsApp and others) in sandbox first. A connection test passes before going live.
- [ ] A test campaign to staff numbers only before customer leads are dialed.
- [ ] Support inbox checked daily; response-time target agreed.
- [ ] Success measures agreed. For example: leads imported, calls connected, appointments booked, weekly active users, fewer than 1% server errors.

## 6. Go / no-go
- [ ] No "Fix" items on the System page.
- [ ] `pnpm typecheck`, `pnpm test:db`, `pnpm test:api` and `pnpm test:web` pass on the release commit.
- [ ] Load test run against staging (`load-test --url …`, read-only) with p95 under 1 s.
- [ ] Rollback plan: redeploy the previous build. Migrations only add things, so the previous build keeps working.
