# Phase 1 completion report — Foundation

Date: 2026-11-27 · Status: **complete, awaiting review.** Phase 2 has not been started.

## 1. Starting point

- The project directory was **empty** (no existing code to reuse or preserve).
- Machine: Windows 11, Node 24.17, pnpm 10.33, Git 2.53, Supabase CLI 2.106.
- **Not installed:** Docker Desktop (so no local Supabase stack or Redis), PostgreSQL, Redis.
- Git Bash is broken on this machine (fork errors), so all commands were run in PowerShell.

Because Docker is unavailable, database behaviour is tested on **PGlite** (real PostgreSQL compiled
to WebAssembly, running in-process). A test-only shim recreates the Supabase pieces the migrations
depend on: the `anon`, `authenticated` and `service_role` roles; `auth.users`, `auth.uid()` and
`auth.jwt()`; and Supabase's broad default privileges.

## 2. Implemented features

**Monorepo and tooling**
- pnpm workspaces, TypeScript 6 strict, Vitest 5, Playwright.
- Root scripts for dev, build, typecheck, test and Supabase.

**Database**
- 3 migrations with RLS enabled on every table.
- Minimal, column-level grants for users; nothing at all for `anon`.
- SECURITY DEFINER RPCs, each with `search_path` pinned.
- Guard triggers for the role hierarchy and the last-owner rule.
- Append-only audit log written by triggers.

**Authentication** (Supabase Auth)
- Registration with email confirmation, login, logout, and "sign out of all devices".
- Password reset, password change, and resending the confirmation email.
- Password policy configured in `supabase/config.toml`.

**Organizations**
- Create an organization (the creator becomes owner).
- List organizations and switch between them; one user can belong to several.
- Update settings, leave, and delete (soft delete, owner only, slug confirmation).
- A default organization per user.
- Suspended organizations stay readable but reject writes.
- `account_ownership_mode` defaults to `customer_owned`.

**Roles and permissions**
- Owner, Admin, Manager, Sales agent and Viewer, plus a platform-level Superadmin flag.
- 8 permissions, enforced in both the database and the API.
- Role hierarchy rules: no self-escalation, and only owners can create owners.

**Invitations**
- 32-byte random tokens, stored only as SHA-256 hashes.
- Expiry between 1 and 30 days; revocation; preview before accepting.
- Accepting requires a confirmed account email matching the invite, and is idempotent.
- Duplicate and existing-member protection.

**Audit log**
- Covers org, member, invitation and profile events, with actor, request id, IP and user agent.
- Cursor-paginated API with microsecond-accurate cursors.

**API** (Express 5)
- 19 endpoints under `/api/v1`, with OpenAPI 3.1 generated from the route definitions; Swagger UI at `/api/docs`.
- JWT verification (HS256 secret or JWKS).
- Security: Helmet headers, CORS allowlist, global and sensitive rate limits, request ids, pino logging with redaction.
- Error envelope that never leaks internals, and health/readiness probes.

**Customer dashboard** (React 19, Vite 8, Tailwind v4, shadcn/ui-style components, Radix, TanStack Query, React Hook Form, Zod)
- Auth pages and onboarding.
- App shell with organization switcher, all 19 navigation items, and a mobile drawer.
- Working pages:
  - **Overview**: real member and invitation counts; no fabricated metrics.
  - **Team**: members, role changes, removal, the invite dialog with its one-time link, and invitation revocation.
  - **Settings**: organization, profile, security and audit log tabs.
- The other 16 navigation items show a clearly marked *Planned — Phase N* page.
- Loading, empty and error states; confirmation dialogs; toasts.
- The header shows the API's integration mode.

**Worker and voice service**
- Runnable skeletons: a BullMQ `system.ping` job, and a voice service with a health endpoint that explicitly refuses media WebSockets.

**Docs and infrastructure**
- README with Windows setup.
- Architecture, security and roadmap docs.
- `.env.example`, `docker-compose.yml` and `docker/Dockerfile`.

## 3. API endpoints

| Method | Path | Permission |
|---|---|---|
| GET | /health, /health/ready | public |
| GET, PATCH | /me | signed in |
| GET, POST | /organizations | signed in |
| GET | /organizations/:orgId | org.read |
| PATCH | /organizations/:orgId | org.update (active org) |
| DELETE | /organizations/:orgId | org.delete |
| POST | /organizations/:orgId/leave | member |
| GET | /organizations/:orgId/members | members.read |
| PATCH | /organizations/:orgId/members/:memberId | members.update_role |
| DELETE | /organizations/:orgId/members/:memberId | members.remove |
| GET, POST | /organizations/:orgId/invitations | members.invite |
| DELETE | /organizations/:orgId/invitations/:invitationId | members.invite |
| GET | /invitations/preview | signed in |
| POST | /invitations/accept | signed in (matching confirmed email) |
| GET | /organizations/:orgId/audit-logs | audit.read |

## 4. Database migrations

| Migration | Contents |
|---|---|
| `20261127000100_identity_core.sql` | profiles, organizations, roles, permissions, role_permissions, organization_members, invitations, platform_admins; seeded roles and permissions; `app.*` RLS helpers; auth.users → profiles sync |
| `20261127000200_identity_rls.sql` | revoke-then-grant privileges, RLS policies, member/invitation guard triggers, RPCs `create_organization`, `delete_organization`, `revoke_invitation`, `get_invitation_preview`, `accept_invitation` |
| `20261127000300_audit_logs.sql` | `audit_logs`, `app.write_audit_log`, audit triggers |

## 5. Actual test results (executed 2026-11-27)

| Suite | Command | Result |
|---|---|---|
| Database: migrations, RLS, tenant isolation, RBAC, invitations, audit | `pnpm test:db` | **68 / 68 passed** (3 files) |
| API: auth, organizations, team, HTTP tenant isolation, security, OpenAPI | `pnpm test:api` | **78 / 78 passed** (5 files) |
| Validation schemas | `pnpm --filter @voxlead/validation test` | **18 / 18 passed** |
| Dashboard unit and component tests | `pnpm test:web` | **29 / 29 passed** (5 files) |
| Worker | `pnpm --filter @voxlead/worker test` | **2 / 2 passed** |
| Voice service | `pnpm --filter @voxlead/voice-service test` | **2 / 2 passed** |
| Playwright E2E (desktop and mobile Chromium) | `pnpm test:e2e` | **16 / 16 passed** (8 tests × 2 viewports) |
| Typecheck, all 7 packages | `pnpm typecheck` | **passed** |
| Production builds: api, worker, voice-service, dashboard | `pnpm build` (per app) | **passed** |
| Built API started | `node apps/api/dist/server.js` | health 200; ready 503 with no DB (correct); /me 401; docs off in production |

Total: **197 Vitest tests and 16 Playwright runs, all passing.**

Problems found and fixed during the phase:

1. Trigger functions in schema `app` still had the default `PUBLIC` execute grant. Fixed with explicit revokes.
2. The invitation BEFORE-INSERT trigger runs before the RLS check, which could have let a later edit leak membership information. It now authorizes first.
3. Audit cursors lost microsecond precision. They now use exact database timestamps.
4. The built API crashed because tsup bundled the CommonJS `pg` package. `pg` is now a direct API dependency.
5. An `<h1>` was nested inside an `<h3>` on the auth pages, and `aria-describedby` pointed at hidden help text. Both fixed.

## 6. Known limitations

- **Nothing has run against a real Supabase stack yet.** Docker is not installed, so `supabase start`, `supabase db reset` and the browser sign-up → confirm → organization → invite journey are untested. The SQL is tested on PGlite with a Supabase shim, which is very close to Supabase but not identical.
- **The API connects to Postgres as `postgres` and runs `SET LOCAL ROLE authenticated`.** This relies on `postgres` being a member of `authenticated`, which Supabase normally grants. It needs confirming on the first real run.
- **Invitation emails are not sent.** The inviter copies a one-time link; email delivery comes in Phase 8.
- **Rate limits use an in-memory store**, so they apply per API instance.
- **The Docker images and `docker-compose.yml` apps profile have not been built or run.**
- **The worker and voice service are skeletons only.**
- **There is no Superadmin UI yet** (Phase 10). The Superadmin flag is read-only through `/me`.
- **The Terms of Service and Privacy Policy referenced at sign-up don't exist yet.**
- **There's no MFA UI, and no data-retention configuration** yet.
- **The repo lives under OneDrive**, so OneDrive syncs every `node_modules` file. Moving the repo is recommended.

## 7. Remaining Phase 1 work

1. Install Docker Desktop, run `supabase start` and `supabase db reset`, and confirm that the migrations apply cleanly on real Supabase.
2. Run the full browser journey locally and fix anything specific to the environment.
3. Optionally, add a Playwright suite against local Supabase that covers that journey end to end.

## 8. Manual configuration and credentials needed

- **Docker Desktop** (needs WSL 2 and a reboot): `winget install Docker.DockerDesktop`. You must install it yourself; it needs admin rights.
- **After `supabase start`**, copy two values from `supabase status -o env` into `.env`: `JWT_SECRET` → `SUPABASE_JWT_SECRET`, and `ANON_KEY` → `VITE_SUPABASE_ANON_KEY`.
- **No paid provider credentials are needed** for Phase 1. None are used, and none should be added yet.
- **Optional:** a free Supabase cloud project for development, as an alternative to Docker (see README).
