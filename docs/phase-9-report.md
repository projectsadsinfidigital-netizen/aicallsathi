# Phase 9 report — Website integration

Status: complete, awaiting review. Migration `20261129000100_website_integration.sql` is **not yet applied to the cloud database** (needs your approval).

## What was built

### Websites and domain verification
- Connect a website by domain (normalized: `https://www.Acme.com/x` → `acme.com`; IPs and single-label names rejected). One domain per organization.
- Each website gets a public site key (`vxs_…`) for the embed snippet and a private verification token.
- Verification methods:
  - **DNS TXT** at `_voxlead.<domain>` = `voxlead-site-verification=<token>`.
  - **File** at `https://<domain>/.well-known/voxlead-verification.txt`. HTTPS on port 443 only, no redirects, refuses hosts that resolve to private/reserved addresses, 4 KB / short timeout.
  - **Simulated**: only in mock integration mode and only for reserved test domains (`*.test`, `*.example`, `*.localhost`).
- Settings: allow subdomains, disable/enable the widget, analytics on/off, remove (leads stay in the CRM).

### Widget (`/api/v1/widget`, public)
- `v1.js` script: renders forms into `<div data-voxlead-form="FORM_ID">`, shows the chat bubble, sends analytics.
- A site answers only when it is verified, active, the organization is active and its plan has the feature. CORS is reflected **per site** for the verified domain only (HTTPS; HTTP only for test domains). Mounted before helmet and the dashboard CORS.
- Requests are `text/plain` JSON (no preflight), 32 KB limit, rate limited.

### Forms → CRM leads
- Form builder: up to 25 fields (text, email, phone, textarea, select, checkbox), each mapped to a contact/lead property or kept as extra detail. Must include an email or phone field.
- Each submission creates a lead with source **Website** (UTM, referrer and landing page kept), or links the contact's existing open lead (logged on its timeline).
- Idempotent per `submissionId`. Honeypot field and instant submits (< 1.5 s) are stored as `spam` with no lead, but answered as success.
- Consent is recorded **only** when the visitor ticks the box, per configured channel, with the exact wording as evidence.

### Chatbot
- Uses a **published** AI agent (Phase 4 rule-based engine, published config, recording disclosure off for text).
- Session token is hashed; 40 visitor messages max. When the visitor leaves contact details: lead (source Website), extracted details, transcript as a lead note, optional consent.
- Never marks Do Not Contact or changes an existing lead's outcome from a chat.

### Analytics
- Cookieless: random visitor id from the browser; no IP, no user agent; only the path is stored (query strings dropped).
- Totals (visitors, page views, form views/submissions, chats, leads, conversion rate), daily series in the org's timezone, top pages, referrers (own domain excluded), UTM sources, per-form views/submissions. 7/30/90 days.

### Dashboard
- New **Website Integration** page (nav item now available): website list, Setup (verification steps, embed snippet, settings), Forms (builder, placement snippet, archive), Chatbot (published agents only, title, colour, consent), Submissions, Chats (transcripts), Analytics.

## Plans
Uses existing plan features: `website_integration` + `websites` limit (Starter 1 / Growth 5 / Business 20), `website_form_builder` (all plans), `website_chatbot` and `website_analytics` (Growth and up). Enforced in the API and, for website creation, also by a database trigger (limit serialized per organization).

## Permissions
- `websites.read`: owner, admin, manager.
- `websites.manage`: owner, admin.
- Reads go through RLS; writes run as the service role after permission and plan checks, attributed in the audit log (`website.created/updated/verified/deleted`, `website.form_*`).

## Verification (all executed)
- `pnpm typecheck` — passes.
- `pnpm test:db` — 110/110 (manager role permission list updated for `websites.read`).
- `pnpm test:api` — 250/250, including new `tests/websites.test.ts` (16 tests): normalization, duplicate domain, RBAC, unverified/disabled sites, origin checks and subdomains, DNS TXT + private-host file refusal, simulated-only-for-test-domains, Starter limits/feature gates, form → lead with consent evidence, idempotency, duplicate linking, validation, honeypot/instant-submit spam, archived forms, chatbot (published agent required, bad token, lead + transcript note + consent), analytics (query strings dropped, referrers, UTM), widget script headers.
- `pnpm test:web` — 60/61 on the full run; the one failure was the navigation guard test expecting Website to be "planned". Updated; that file then passed 4/4. New `websites-page.test.tsx` (5 tests) passes.
- Not run: `pnpm test:e2e`, and the widget script in a real browser on a real website.

## Not done / limits
- No callback-request widget (the roadmap row mentions callbacks); website leads are never called automatically by design. Can be added as a form + workflow later.
- Chatbot is the rule-based engine (no LLM).
- Analytics are first-party and approximate (ad blockers, no bot filtering beyond rate limits).
- Rate limiting is in-memory (single API instance).
- `PUBLIC_API_URL` must be set in production so the embed snippet points at the public API host.

## Next step
Review. Then, with your approval: apply migration `20261129000100` to the cloud database, and start Phase 10.
