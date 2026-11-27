# VoxLead

Multi-tenant AI voice calling, lead generation, CRM and business-automation SaaS.

VoxLead is **paid subscription software**. Customers connect and pay for **their own** third-party
providers (AI voice, telephony, WhatsApp, SMS, email, ads). Provider accounts default to
`customer_owned`; VoxLead never pays for, bundles, or proxies customer provider usage.

> **Status: Phase 1 (Foundation) complete.** Authentication, organizations, roles and permissions,
> invitations, audit logs, Row Level Security and tenant isolation are implemented and tested.
> Every other dashboard section is clearly marked *Planned* with its roadmap phase.
> See [docs/phase-1-report.md](docs/phase-1-report.md) and [docs/roadmap.md](docs/roadmap.md).

## Repository layout

```text
apps/
  api/                 Express 5 REST API (TypeScript, OpenAPI at /api/docs)
  customer-dashboard/  React 19 + Vite + Tailwind v4 + shadcn/ui-style components
  worker/              BullMQ background worker (skeleton — Phase 1 plumbing only)
  voice-service/       Persistent voice/WebSocket service (skeleton — Phase 6)
packages/
  database/            Postgres client, RLS request context, error mapping, PGlite test harness
  shared-types/        Roles, permissions, DTOs shared by API and frontend
  validation/          Zod schemas shared by API and frontend
supabase/
  config.toml          Local Supabase configuration (auth settings, ports)
  migrations/          All schema changes (SQL)
  seed.sql
docker/Dockerfile      Image for api / worker / voice-service
docker-compose.yml     Redis (+ optional containerized apps)
docs/                  Architecture, security, roadmap, phase reports
```

Planned for later phases: `apps/admin-dashboard` (Phase 10), `apps/website-widget` (Phase 9),
`packages/ui`, `packages/integrations`, `packages/ai-engine`, `packages/workflows`.

---

## Windows setup (PowerShell)

### 1. Prerequisites

| Tool | Needed for | Install |
|---|---|---|
| Node.js 22+ (LTS) | everything | https://nodejs.org or `winget install OpenJS.NodeJS.LTS` |
| pnpm 10 | package manager | `npm install -g pnpm@10` (or `corepack enable`) |
| Git | source control | `winget install Git.Git` |
| Docker Desktop | **local Supabase + Redis** | `winget install Docker.DockerDesktop` (needs WSL 2, then a reboot) |
| Supabase CLI | migrations, local stack | `npm install -g supabase` |
| VS Code | editor | `winget install Microsoft.VisualStudioCode` |
| Postman (optional) | API exploration | `winget install Postman.Postman` |

> **Tip — OneDrive:** keeping the repo under a OneDrive-synced folder makes OneDrive sync
> thousands of `node_modules` files. Prefer a path like `C:\dev\voxlead`, or exclude the folder from sync.

Check your versions:

```powershell
node --version; pnpm --version; git --version; supabase --version; docker --version
```

### 2. Install dependencies

```powershell
cd C:\path\to\voxlead
pnpm install
pnpm --filter @voxlead/customer-dashboard exec playwright install chromium   # for E2E tests
```

### 3. Run the tests (no Docker or credentials needed)

The database tests run every real migration on an **embedded Postgres (PGlite)**, so RLS and
tenant isolation are verified without Docker.

```powershell
pnpm typecheck        # TypeScript across all packages
pnpm test             # unit + integration + DB/RLS + API tests
pnpm test:e2e         # Playwright (starts the dashboard automatically)
```

### 4. Start local Supabase (requires Docker Desktop running)

```powershell
pnpm db:start                  # = supabase start (first run downloads images)
supabase status -o env         # shows API URL, keys and JWT secret
pnpm db:reset                  # applies supabase/migrations + seed.sql to the local DB
```

Local URLs: Studio http://127.0.0.1:54323 · Mail viewer (confirmation emails) http://127.0.0.1:54324

### 5. Configure environment

```powershell
Copy-Item .env.example .env
notepad .env
```

From `supabase status -o env`, copy:

- `JWT_SECRET` → `SUPABASE_JWT_SECRET`
- `ANON_KEY` (or `PUBLISHABLE_KEY`) → `VITE_SUPABASE_ANON_KEY`

The defaults for `SUPABASE_URL`, `DATABASE_URL` and `VITE_*` URLs already match the local CLI.
**Never** put the service-role key in any `VITE_*` variable (the dashboard refuses to start if you do).

### 6. Run the apps

```powershell
pnpm dev                       # API (http://localhost:4000) + dashboard (http://localhost:5173)
```

Optional, in separate terminals:

```powershell
docker compose up -d redis     # Redis for the worker
pnpm dev:worker                # BullMQ worker (skeleton)
pnpm dev:voice                 # voice-service (skeleton, http://localhost:4100/health)
```

API documentation: http://localhost:4000/api/docs (OpenAPI JSON at `/api/v1/openapi.json`).

### 7. Try it

1. Open http://localhost:5173 → **Create an account**.
2. Open the mail viewer http://127.0.0.1:54324 and click the confirmation link.
3. Create your organization → **Team** → **Invite member** → copy the one-time link
   (invitation emails are not sent automatically until Phase 8).
4. Register the invited email in another browser profile, confirm it, open the link, accept.

To make yourself a VoxLead **Superadmin** locally (Studio → SQL editor):

```sql
insert into public.platform_admins (user_id)
select id from public.profiles where email = 'you@example.com';
```

### Without Docker: free Supabase cloud project (alternative)

1. Create a project at https://supabase.com (free tier) — use it for **development only**.
2. `supabase login` → `supabase link --project-ref <ref>` → `supabase db push`
3. In `.env`: `SUPABASE_URL=https://<ref>.supabase.co`, leave `SUPABASE_JWT_SECRET` empty if the project
   uses asymmetric JWT signing keys (the API then verifies via JWKS), set `DATABASE_URL` to the
   project's connection string with `DATABASE_SSL=true`, and `VITE_SUPABASE_*` to the project URL and anon key.
4. In the Supabase dashboard → Auth → URL configuration, add `http://localhost:5173/**` as a redirect URL.

---

## Useful commands

| Command | What it does |
|---|---|
| `pnpm dev` | API + dashboard in watch mode |
| `pnpm build` | Build all apps |
| `pnpm typecheck` | Type-check every package |
| `pnpm test` | All Vitest suites |
| `pnpm test:db` / `test:api` / `test:web` | One suite |
| `pnpm test:e2e` | Playwright E2E (desktop + mobile) |
| `pnpm db:start` / `db:stop` / `db:reset` / `db:status` | Local Supabase |
| `supabase migration new <name>` | Create a new migration file |

## Key principles

- **Tenant isolation in the database.** Every tenant-owned table has RLS. The API executes user
  queries as the `authenticated` role with the caller's verified JWT claims — RLS applies even if
  application code has a bug. Backend middleware checks permissions too (defense in depth).
- **Mock by default.** `VOXLEAD_INTEGRATION_MODE=mock`. No real calls, messages or payments are ever
  made automatically; switching to live requires explicit customer activation (later phases).
- **No fake functionality.** Unbuilt sections are labelled *Planned — Phase N*. No fabricated metrics.
- **Secrets stay server-side.** Only public values (`VITE_*`) reach the browser.
- **Compliance is configurable, not guaranteed.** VoxLead provides consent, DND, calling-window and
  disclosure controls in later phases; customers must obtain their own legal and provider review.

More: [docs/architecture.md](docs/architecture.md) · [docs/security.md](docs/security.md)
