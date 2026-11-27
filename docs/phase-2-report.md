# Phase 2 completion report — Subscription system

Date: 2026-11-27 · Status: **complete, awaiting review.** Phase 3 has not been started.

## 1. What was built

**Database** (`supabase/migrations/20261127000400_billing.sql`)
- Tables: plans, plan_prices, plan_price_provider_refs, plan_features, plan_entitlements, subscriptions,
  subscription_items, invoices, subscription_payments, refunds, payment_events, subscription_events.
- RLS on every table. Customers can **read** their org's billing records (`billing.read`) and can **never write** them.
  Catalog writes: Superadmins only. Webhook events: Superadmins only.
- Access state computed in SQL from timestamps: `none | trialing | active | renewal_pending | grace | paused | expired`.
  Only trialing/active/renewal_pending (2-day webhook leeway)/grace grant features.
- RPCs: `get_billing_state` (any member), `start_trial` (billing.manage; one trial per org and per user).
- Enforcement in the DB as well as the API: inviting members requires access + a free seat (`VX402`).
- `app.billing_sweep()` materializes expiries; called every 15 min by the worker.
- New permissions `billing.read`, `billing.manage` (owner, admin). Lifecycle events mirrored to the audit log.
- Seeded plans: Starter ₹2,499 / Growth ₹6,999 / Business ₹14,999 per month, Enterprise custom. Prices are
  tax-inclusive (18% GST shown on invoices). 14-day trials. All editable by Superadmin.

**API**
- Customer: `/organizations/:orgId/billing/{state, plans, subscription, invoices, invoices/:id, payments, trial,
  checkout, change-plan, scheduled-change, cancel, resume, pause, unpause}`.
- Mock-only: `billing/mock/checkouts/:id/complete`, `billing/mock/renewal` (404 outside mock mode).
- Webhooks: `POST /api/v1/webhooks/razorpay`, `/webhooks/stripe` — raw-body HMAC verification (Stripe: 5-min replay window),
  idempotent on `(provider, event_id)`, whole event processed in one transaction, safe against metadata spoofing and
  out-of-order delivery.
- Superadmin: `/admin/billing/{plans, plans/:id, plans/:id/prices, prices/:id, plans/:id/entitlements, subscriptions,
  payment-events, payments/:id/refunds}`.
- Entitlement middleware: routes declare `billing: { access, feature, limit }`.
- Lifecycle: trial → checkout → activation (trial superseded) → upgrade now (prorated) / downgrade at renewal →
  renewal → failed payment → grace (`BILLING_GRACE_DAYS`) → recovery or expiry; cancel at period end / resume;
  optional pause (`BILLING_ALLOW_PAUSE`); refunds (full/partial). Data is never deleted.
- Safety: `BILLING_MODE=mock` default; sandbox refuses live keys and live refuses test keys; mock mode registers no
  real provider at all. Provider errors return `PAYMENT_PROVIDER_ERROR` without leaking details.
- Currency/provider by org country: IN → INR/Razorpay, others → USD/Stripe.

**Dashboard** — Subscription page (plans, monthly/annual, trial, checkout via Razorpay Checkout / Stripe-hosted /
simulated, upgrade/downgrade, cancel/resume, payment confirmation polling), simulated checkout page, Invoices page
(invoices + payment history), printable invoice, app-wide subscription banner. Clear notice that provider usage is billed
by the customer's own providers.

**Worker** — `billing.sweep` job scheduled every 15 minutes (needs `DATABASE_URL`).

## 2. Test results (executed 2026-11-27)

| Suite | Result |
|---|---|
| `pnpm test:db` (incl. 22 new billing RLS/lifecycle tests) | **90 / 90 passed** |
| `pnpm test:api` (incl. 29 lifecycle, 19 webhook, 21 unit tests) | **147 / 147 passed** |
| `pnpm test:web` (incl. 8 billing page tests) | **37 / 37 passed** |
| Validation / worker / voice-service | **18 / 4 / 2 passed** |
| `pnpm test:e2e` (now runs on the production bundle via `vite preview`) | **16 / 16 passed** |
| `pnpm typecheck` (7 packages), builds of api / worker / voice-service / dashboard | **passed** |

Total: **298 Vitest tests + 16 Playwright runs, all passing.** One flaky ordering issue was found and fixed
(lifecycle events now use `clock_timestamp()`); the lifecycle suite then passed 3 runs in a row.

## 3. Not verified / known limitations
- **No real Razorpay or Stripe call has been made.** Adapters are tested with stubbed HTTP against their documented
  APIs. A sandbox run with real test keys is needed before going live.
- **The billing migration is not yet applied to the cloud database** (needs your approval).
- Razorpay cannot withdraw a scheduled cancellation via API (returns `NOT_SUPPORTED_BY_PROVIDER`).
- Paying during a trial ends the trial immediately (remaining trial days are not carried over).
- Refunds issued directly in a provider dashboard are matched only by payment id; Stripe API versions that omit
  `payment_intent` on invoices may need manual reconciliation (`/admin/billing/payment-events`).
- Invoices are VoxLead records, not legally reviewed GST tax invoices (no GSTIN, address or HSN/SAC yet).
- Superadmin UI is Phase 10; plan management is API-only for now.
- Seat limit is enforced at invitation time; lowering a plan's limit does not remove existing members.

## 4. Decisions to confirm
1. USD prices ($29 / $79 / $179 per month) are **placeholders**.
2. Annual price = 10 × monthly. Trials = 14 days on Starter/Growth/Business.
3. Prices are GST-inclusive. Grace period = 7 days. Pause disabled by default.
4. Suggested limits: team members 3/10/25, AI agents 1/5/20, websites 1/5/20, Enterprise unlimited.
5. Feature split per plan (see the migration seed).
6. `billing.read`/`billing.manage` for owner and admin only.

## 5. To go live (manual)
1. Approve applying the billing migration to Supabase cloud.
2. Create Razorpay + Stripe **test** accounts (VoxLead's own business accounts), set `BILLING_MODE=sandbox` and keys,
   register webhooks to `/api/v1/webhooks/razorpay` and `/webhooks/stripe` (needs a public HTTPS API URL).
3. Run a sandbox purchase end to end, then switch to `live` deliberately.
4. Have an accountant review invoice/GST format.
