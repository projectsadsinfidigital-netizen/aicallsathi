# Phase 10a report — Reports, support, Superadmin console, developer console

Status: complete, awaiting review. Migration `20261130000100_support_reports_developer.sql` was applied to the cloud database on 2026-11-29.

Phase 10 was split (agreed 2026-11-29): **10a** = product features below; **10b** = security review, monitoring, load testing, pilot readiness.

## What was built

### Reports (`GET /organizations/:orgId/reports?days=7|30|90`)
- Leads: total, won, lost, by source (with win rate), by stage.
- Calls: total, connected, talk minutes, by status, by outcome, per agent (connected rate, average talk time).
- Campaigns (recent or running): leads, completed, attempts. Messages per channel (sent, received, failed). Appointments booked / cancelled.
- Runs through RLS, so a report counts only what the user can already see. Dashboard **Reports** page (nav item now available).

### Support tickets
- Customers (`support.manage`) open tickets (subject, category, priority low/normal/high), reply and close. Works while the organization is **suspended or unpaid**.
- The ticket is flagged **priority support** from the plan (`priority_support`). Max 20 open tickets per organization.
- VoxLead staff: inbox across all organizations (open first, priority support first, then urgency). They can reply as "VoxLead Support", add **internal notes** (never returned to customers, enforced by RLS and by the API), set status/priority, and assign (staff only).
- Status flow: customer reply → `open`; staff reply → `pending`. Audit: `support.ticket_created/updated/closed`.
- Dashboard **Support** page (nav item now available). The new-ticket form warns never to include passwords or credentials.

### Superadmin console (`/admin`, platform staff only)
- Overview: organizations, users, subscriptions by status, active plans, 30-day usage (calls, minutes, messages, leads, website leads), open tickets.
- Organizations: search and filter; detail page with members, 30-day usage, connected integrations (provider/environment/status only, never credentials) and recent audit log.
- **Suspend** (reason required, shown to the customer) and **reactivate**. Uses the existing org status, so features stop through the existing guards. Audited as `organization.suspended/reactivated` with the Superadmin as actor.
- Users: search; memberships and staff flag. Support inbox. Subscriptions (read-only, existing billing endpoint).
- Reached from the account menu ("Superadmin console") when `isSuperadmin`.

### Developer console (Settings → Developer)
- API keys (existing), public API base URL, API docs link (when docs are enabled), plan API access warning.
- **Request log**: every authenticated public API request (method, path, status, duration, key). No bodies, no query strings, no IP. Written after the response is sent; a failed log write never affects the response.
- Last 24 h requests and errors. Recent integration events (connection tests, credential changes, provider errors).

### Landing page and plan management (added on request)
- Public **landing page** at `/` for visitors (signed-in users still go straight to their dashboard). It has a hero, features, the customer-owned-accounts and consent principles, FAQ, and **live pricing** from the new `GET /public/plans` (no sign-in; only active public plans and active prices; cached 5 minutes) with month/year and INR/USD toggles.
- Superadmin **Plans & pricing** (`/admin/plans`), built on the existing admin billing API:
  - Create plans.
  - Edit name, description, trial days, sort order, public and custom flags; archive or re-activate.
  - Add prices (amount entered in rupees/dollars, stored in minor units; tax %; optionally archive the current price). Price amounts stay immutable, and existing subscribers keep their price.
  - Edit features and limits (empty = unlimited). These apply immediately to every organization on the plan.
- The "Contact sales" link uses a placeholder address (`sales@voxlead.example`) — replace it before launch.

## Permissions
- `reports.read`: owner, admin, manager, viewer.
- `support.manage`: owner, admin, manager.
- Developer console: existing `api_keys.manage` (owner, admin).
- Superadmin routes: `superadmin: true` (platform_admins).

## Verification (all executed)
- `pnpm typecheck` passes.
- `pnpm test:db` 110/110 (role permission lists updated).
- `pnpm test:api`: full run 257/258. The one failure was the viewer-permissions assertion in `organizations.test.ts`, which now also includes `reports.read` (by design). After updating it, that file passed 15/15. New `tests/platform.test.ts` (8 tests) covers: reports + RBAC + period validation; ticket creation with plan-based priority support, validation, customer-cannot-set-urgent; staff replies, internal notes hidden from customers, auto-assignment; reopen on customer reply; assignee must be staff; closed tickets refuse replies; Superadmin-only access; stats, org search, detail without secrets, users; suspend (features blocked, support still works, audited with actor) and reactivate; the API request log (statuses, key name, query strings not stored, 24 h counts, RBAC).
- `pnpm test:web` 68/68, including the new `platform-pages.test.tsx` (reports, support, staff inbox internal notes, suspend dialog, non-staff blocked) and the updated navigation test.
- After adding the landing page and plan editor, full runs were `pnpm test:api` 259/259 (incl. public pricing hides hidden/archived plans) and `pnpm test:web` 73/73 (incl. `plans-landing.test.tsx`: live pricing and currency switch, signed-in redirect, add price in minor units, save entitlements, archive plan). `pnpm typecheck` passes.
- Not run: `pnpm test:e2e`; manual browser check.

## Not done / limits
- No email notifications for ticket replies (no platform email sender yet; customer-owned email accounts are not used for VoxLead's own mail).
- No ticket attachments.
- `api_request_logs` has no retention job yet (planned with monitoring in 10b).
- Reports have no CSV export or charts (tables and totals only).
- Superadmin cannot impersonate users (deliberately not built).

## Next step
Review, then Phase 10b (awaiting approval).
