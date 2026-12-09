# Deployment — aicallsathi.com

| Part | Host | Address |
|---|---|---|
| Landing page + dashboard (static) | Vercel | `https://aicallsathi.com` (`www` redirects to it) |
| API (Express, scheduler, webhooks) | Render, Free plan (kept awake by an uptime ping), Singapore | `https://api.aicallsathi.com` |
| Database + Auth | Supabase (existing cloud project) | — |

Config in the repo: [`render.yaml`](../render.yaml) and
[`apps/customer-dashboard/vercel.json`](../apps/customer-dashboard/vercel.json).
Secrets are typed into each dashboard. They are never committed.

## 1. API on Render

1. Push `main` to GitHub.
2. In Render, go to **New → Blueprint**, pick the repo, and Render reads `render.yaml`.
3. Fill in the secret values it asks for. They are the same as your `.env`, except:
   - `DATABASE_URL`: the Supabase **session pooler** URL (`…pooler.supabase.com:5432`).
     Render can't reach the direct `db.<ref>.supabase.co` host, because it uses IPv6 only.
   - `SUPABASE_URL`: `https://<project-ref>.supabase.co`.
   - `CREDENTIALS_ENCRYPTION_KEY`: the **same** key as today, so the provider credentials
     already saved in the database can still be decrypted.
   - Razorpay keys: leave them empty until the merchant account is live. Checkout shows
     "unavailable" until they are set.
4. After the first deploy, `https://aicallsathi-api.onrender.com/api/v1/health` should return `ok`.
5. **Keep it awake (free plan):** a free service sleeps after 15 minutes without traffic. While it sleeps, the
   scheduler stops and the first request takes about a minute, which is long enough for Twilio webhooks to fail.
   Create a free monitor at uptimerobot.com: HTTP(s), URL `https://api.aicallsathi.com/api/v1/health`, every 5 minutes.
   750 free hours a month is enough for one service running all the time. Switch to Starter ($7/month) for paying customers.
6. In **Settings → Custom Domains**, add `api.aicallsathi.com`. Render shows the DNS target (step 3).

## 2. Dashboard on Vercel

1. In Vercel, go to **Add New → Project**, pick the repo, and set **Root Directory** to `apps/customer-dashboard`.
   Vercel installs the pnpm workspace from the repo root on its own.
2. Add these environment variables (Production). They are public values only:
   - `VITE_SUPABASE_URL` = `https://<project-ref>.supabase.co`
   - `VITE_SUPABASE_ANON_KEY` = the anon / publishable key
   - `VITE_API_URL` = `https://api.aicallsathi.com` (no `/api/v1`)
3. Deploy, then add the domains `aicallsathi.com` and `www.aicallsathi.com`. Make `www` redirect to the apex.

## 3. DNS at GoDaddy (aicallsathi.com → DNS → Manage DNS)

| Action | Type | Name | Value |
|---|---|---|---|
| **Delete** | A | `@` | Parked |
| Add | A | `@` | `76.76.21.21` (Vercel) |
| **Edit** existing | CNAME | `www` | `cname.vercel-dns.com` |
| Add | CNAME | `api` | `aicallsathi-api.onrender.com` |

- If Vercel or Render shows a different value on its domain screen, use theirs.
- Keep the NS, SOA, `_domainconnect` and `_dmarc` records.
- Changes usually take effect in minutes. Both hosts issue HTTPS certificates on their own once DNS resolves.

## 4. After DNS works

- **Supabase → Authentication → URL Configuration**
  - Site URL: `https://aicallsathi.com`
  - Redirect URLs: add `https://aicallsathi.com/**`
  - Keep `http://localhost:5173/**` for development.
- **Superadmin → Platform settings → Public API URL**: set it to `https://api.aicallsathi.com`, or clear it
  so the server value is used. A value saved here **overrides** the server's `PUBLIC_API_URL`.
  Local development uses the same database, so an old tunnel URL saved here would break production webhooks.
- **Webhooks at the providers** (when they are switched on):
  - Razorpay: `https://api.aicallsathi.com/api/v1/webhooks/razorpay`
  - Twilio demo number: Twilio uses the URLs the API sends with each call, so there is nothing to set.
- **Superadmin → System**: the readiness checklist should show no failures.

## 5. Email on the domain

The landing page links to `sales@aicallsathi.com`. The domain has **no MX records**, so mail to
it bounces until a mailbox is set up. GoDaddy/Microsoft 365, Google Workspace and Zoho Mail all
give the MX, SPF and DKIM records to add. Set up SPF and DKIM before sending any email from the domain.
The existing `_dmarc` record (`p=quarantine`) means unauthenticated mail gets quarantined.

## Not deployed yet

- **Worker (BullMQ billing sweep):** needs Redis. The API's own scheduler already covers campaigns,
  workflows and retention. Add a Render background worker and Redis once paid billing goes live.
- **Voice service:** not needed for the current Twilio-based calls.
- **Rate limits:** counts are kept in memory. That's fine for one Render instance; use Redis
  before scaling to more than one.
