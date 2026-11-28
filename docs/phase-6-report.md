# Phase 6 completion report — Voice engine

Date: 2026-11-28 · Status: **complete, awaiting review.** Phase 7 has not been started.

## 1. What was built

**Database** (`supabase/migrations/20261128000100_calls.sql`)
- `calls`: organization, direction, lead, contact, AI agent + **version**, campaign (Phase 7), provider account,
  provider, **provider call id**, `customer_owned`, **environment**, **consent reference**, status, queued/started/
  answered/ended times, duration, recording reference, transcript, engine state, extraction, summary, disposition.
- `call_events` (every status change and webhook, de-duplicated), `provider_usage` (voice seconds — informational;
  the customer's provider bills them), `phone_numbers.inbound_agent_id`.
- Permissions: `calls.read` (all roles; agents see calls of their leads), `calls.make` (owner, admin, manager, sales agent).
  Writes only via the API. RLS by lead visibility.

**Call flow**
- Calls start **only** when a user clicks **Start call** (or a caller dials in) — never automatically.
- Before dialing: lead visible to the user, contact has a phone, **not Do Not Contact**, user **confirms consent**
  (stored as `manual_attestation` with who/when), agent **published** (calls pin the version), provider account
  connected, environment within the server ceiling, language supported by the provider, from-number on that account,
  plan includes AI agents, ≤ `MAX_ACTIVE_CALLS_PER_ORG` active calls.
- **Status comes from the provider** (signed Twilio callbacks) or the simulator. Statuses only move forward;
  duplicates are ignored; calls without a final status after 2 hours are closed as **failed** (never "completed").
- **Post-call (exactly once):** structured extraction + summary + disposition → lead fields (budget, timeline,
  location, requirements, appointment interest, last call outcome), a call-summary note, an activity, usage. A **real**
  caller saying "don't call me" marks the contact Do Not Contact immediately (simulations never do).

**Providers**
- **VoxLead Simulator** — full call lifecycle with no phone; you play the person being called; outcomes completed /
  no answer / busy / failed. Everything labelled SIMULATED.
- **Twilio (outbound + inbound)** — built from Twilio's docs (checked 2026-11-28): `Calls.json` with status callbacks
  (initiated, ringing, answered, completed) and optional recording; TwiML `<Gather input="speech">` turn-taking
  (`actionOnEmptyResult`, en-IN via the documented `experimental_conversations` model), `<Say>` basic voices, `<Dial>`
  for human transfer, `<Hangup/>`. Every webhook is verified with **X-Twilio-Signature using the customer's own auth
  token** (our implementation matches Twilio's published example vector). Inbound: choose a published agent per
  number; VoxLead shows the two URLs to paste into the Twilio console (we don't change your Twilio settings).
  Unknown inbound callers become contacts + leads (source "Inbound call", consent reference `inbound_call`).
- **Not yet:** Exotel and Plivo calling, Sarvam voices on calls, Hindi/other Indian languages on Twilio — refused
  with a clear message rather than attempted, because the needed provider features weren't verified.

**The agent's "brain"** is the Phase 4 rule-based engine (approved-knowledge-only answers, disclosures, opt-out,
handoff). Twilio provides speech recognition and voice. An LLM-backed brain can plug in later using the compiled prompt.

**Dashboard** — **Call** button on leads (agent + line + consent), **Calls** (live list), **Call detail** (live
status, transcript, extraction, status history; simulator controls), **Conversations** (summaries), inbound agent
setting + webhook URLs on Twilio numbers.

## 2. Test results (executed 2026-11-28)

| Suite | Result |
|---|---|
| `pnpm test:db` | **110 / 110 passed** |
| `pnpm test:api` (incl. 15 call tests: guardrails, simulator, Twilio signed webhooks, inbound, opt-out, failures, duplicates) | **212 / 212 passed** |
| `pnpm test:web` (incl. 2 call page tests) | **51 / 51 passed** |
| agent-engine / validation / worker / voice-service | **17 / 18 / 4 / 2 passed** |
| `pnpm test:e2e` | **16 / 16 passed** |
| `pnpm typecheck`; builds of api, worker, dashboard | **passed** |

Total: **414 Vitest tests + 16 Playwright runs, all passing.** Twilio tests use a stubbed network shaped like the
documented API. **No real phone call has been placed yet.**

## 3. To make a real test call (your own Twilio trial)
1. Twilio trial account (your name). Verify the phone you'll call. Trials only call verified numbers in your sign-up country.
2. `.env`: `VOXLEAD_INTEGRATION_MODE=sandbox`; run a tunnel (`ngrok http 4000`) and set `PUBLIC_API_URL=https://…`; restart.
3. Integrations → Connect Twilio (sandbox) with your Account SID + Auth Token → your Twilio number appears.
4. Publish an **English** agent; create a lead with your verified number; **Call** → choose the agent and Twilio line → confirm consent → Start.

## 4. Known limitations
- Turn-based speech (Twilio Gather) — natural pauses, not full-duplex streaming; no barge-in.
- Rule-based agent brain (no LLM yet). English only on Twilio.
- Recordings stay in the customer's Twilio account (VoxLead stores the reference only).
- No hang-up button for real calls yet (Twilio's call-update API not verified); calls end via the agent or the callee.
- Campaign dialing, retries and calling windows are Phase 7.
- **Migration not applied to the cloud database yet** (needs approval).
