# VoxLead — project rules for Claude

Multi-tenant SaaS: AI voice calling, lead generation, CRM. Paid subscription software (NOT freemium).
Roadmap: `docs/roadmap.md`. Phase reports: `docs/phase-N-report.md`.

## Working rules
- One phase at a time. **Stop after each phase and wait for explicit approval** before starting the next.
- Minimal, targeted changes. Reuse existing components/helpers; no rewrites.
- Never claim a test passed unless it was executed. Report real results.
- Keep replies concise.
- Windows machine: use PowerShell (Git Bash is broken). No Docker; DB tests run on PGlite.

## Non-negotiable product rules
- Never expose provider secrets or the Supabase service-role key to the frontend (`VITE_*` = public only).
- Never hardcode credentials. Never use the owner's personal provider accounts for customer usage.
- Mock mode is the default (`VOXLEAD_INTEGRATION_MODE`, `BILLING_MODE`). Never switch to sandbox/live automatically.
- Never start real calls or send messages automatically; consent checks required.
- VoxLead subscription billing is separate from customer provider usage (customers pay providers directly).
- Default `account_ownership_mode` = `customer_owned`. Never ask customers for third-party passwords.
- Never trust frontend payment success; only verified provider webhooks change payment state.

## Architecture
- pnpm monorepo: `apps/api` (Express 5), `apps/customer-dashboard` (React 19/Vite/Tailwind v4), `apps/worker` (BullMQ),
  `apps/voice-service`; `packages/{database,shared-types,validation}`.
- Supabase Postgres + RLS. API runs user queries via `withUserContext` (role `authenticated` + JWT claims);
  trusted work via `withServiceContext` (optional `actorUserId` for audit attribution).
- SQL errors: custom SQLSTATE `VX4xx`, message = machine code (mapped in `packages/database/src/errors.ts`).
- Every migration ending with new `app.*` functions must `revoke execute on all functions in schema app from public`.
- Never edit a migration already applied to the cloud DB; add a new one.
- Routes: `defineRoute` in `apps/api/src/modules/*` with `permission`, `superadmin`, `billing` (entitlement gate).
- Billing: `apps/api/src/billing/` (providers: mock/razorpay/stripe; `BillingService` = lifecycle + webhook processor).

## Commands
`pnpm typecheck` · `pnpm test:db` · `pnpm test:api` · `pnpm test:web` · `pnpm test:e2e` · `pnpm dev`
