# VoxLead architecture (Phase 1)

## Components

| App / package | Runtime | Responsibility |
|---|---|---|
| `apps/customer-dashboard` | Browser (static hosting) | Customer UI. Talks to Supabase Auth directly (sign-up/in, reset) and to the API for everything else. |
| `apps/api` | Persistent Node.js | REST API `/api/v1`. Verifies Supabase JWTs, authorizes, runs SQL under RLS. |
| `apps/worker` | Persistent Node.js | BullMQ consumer (Phase 1: `system.ping` only). |
| `apps/voice-service` | Persistent Node.js | Future provider media-stream WebSockets (Phase 6). Must not run on serverless. |
| Supabase | Managed / local Docker | Postgres, Auth (GoTrue), Storage, Realtime. |
| Redis | Managed / local Docker | BullMQ queues; later shared rate-limit store. |

Workspace packages are consumed as TypeScript source and bundled into each Node app by tsup;
Vite compiles them for the browser.

## Request flow

```text
Browser ──(email+password)──► Supabase Auth ──► access token (JWT, role=authenticated)
Browser ──Bearer JWT──► API
  requestId → helmet/CORS → rate limit → JSON (100 kB)
  → requireAuth        verify JWT (HS256 secret or JWKS), aud=authenticated, iss, exp
  → loadOrganization   /organizations/:orgId → caller's active membership (404 if none)
  → requireActiveOrg   writes blocked while suspended
  → requirePermission  e.g. members.invite
  → handler            withUserContext(db, claims, meta, tx => …)
                         BEGIN
                         set_config('request.jwt.claims', claims, true)
                         set_config('voxlead.request_id' / ip / user_agent, …, true)
                         SET LOCAL ROLE authenticated      ← RLS now applies
                         … queries …
                         COMMIT
```

The API never uses a privileged role for user requests. `withServiceContext` (`service_role`,
bypasses RLS) exists only for trusted system work (health checks today; webhooks/jobs later).

## Tenancy model

- `organizations` is the tenant. Every tenant-owned row carries `organization_id`.
- Users (`auth.users` → `public.profiles`) can belong to many organizations via
  `organization_members` (role + status).
- Organization switching is a URL concern (`/o/:orgId/...`); the API re-checks membership per request.
- Organizations are soft-deleted (`status = 'deleted'`): data is retained for the retention policy
  (to be configured in a later phase), never destroyed automatically.
- `account_ownership_mode` defaults to `customer_owned`; `platform_managed` is reserved.

## Roles and permissions

System roles (rank) and their Phase 1 permissions:

| Permission | Owner (100) | Admin (80) | Manager (60) | Sales agent (40) | Viewer (20) |
|---|:-:|:-:|:-:|:-:|:-:|
| org.read | ✓ | ✓ | ✓ | ✓ | ✓ |
| org.update | ✓ | ✓ | | | |
| org.delete | ✓ | | | | |
| members.read | ✓ | ✓ | ✓ | ✓ | ✓ |
| members.invite | ✓ | ✓ | | | |
| members.update_role | ✓ | ✓ | | | |
| members.remove | ✓ | ✓ | | | |
| audit.read | ✓ | ✓ | | | |

Later phases add permissions (leads.*, agents.*, campaigns.*, billing.* …) through migrations and
assign them to roles. `roles.organization_id` already allows organization-specific custom roles.

**Superadmin** is a platform role (`public.platform_admins`), separate from organization roles.
In Phase 1 it only grants read access to organizations and audit logs; the Superadmin app is Phase 10.

Hierarchy rules (enforced by trigger `app.guard_organization_member_change`):

- Owners can assign any role and manage anyone.
- Others can assign roles up to their own rank (never `owner`) and manage only members with a
  strictly lower rank. Nobody can change their own role/status.
- An organization always keeps at least one active owner.

## Database

Migrations in `supabase/migrations`:

| File | Contents |
|---|---|
| `20261127000100_identity_core.sql` | `profiles`, `organizations`, `roles`, `permissions`, `role_permissions`, `organization_members`, `invitations`, `platform_admins`; seeded roles/permissions; RLS helper functions in private schema `app`; auth.users → profiles sync |
| `20261127000200_identity_rls.sql` | Privileges (revoke-all then minimal column-level grants), RLS policies, guard triggers, RPCs `create_organization`, `delete_organization`, `revoke_invitation`, `get_invitation_preview`, `accept_invitation` |
| `20261127000300_audit_logs.sql` | Append-only `audit_logs` written by triggers with request metadata |

SQL functions raise custom SQLSTATEs (`VX401/403/404/409/410/422/429`) whose message is a machine
code (e.g. `LAST_OWNER`); `@voxlead/database` maps them to HTTP status + code.

## Environments

`VOXLEAD_INTEGRATION_MODE` = `mock` (default) | `sandbox` | `live`. Phase 1 contains no provider
adapters; the mode is surfaced in `/health` and in the dashboard header. Later phases store
sandbox and live credentials separately and require explicit customer activation for live.

## Deployment (preliminary — finalized in Phase 10)

- Dashboard: static hosting (Vercel / Cloudflare Pages). Only `VITE_*` public values.
- API, worker, voice-service: persistent Node hosting (container). Voice-service needs long-lived WebSockets.
- Database/Auth: Supabase (separate projects for development, staging, production).
- Redis: managed Redis. Set `TRUST_PROXY_HOPS` correctly behind load balancers.
