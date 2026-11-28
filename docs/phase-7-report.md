# Phase 7 report — Campaigns, workflows, appointments, consent

Status: complete, awaiting review. Migration `20261128000200_campaigns_workflows.sql` is **not yet applied to the cloud database**.

## What was built

### Consent and the compliance guard
- `consent_records` stores organization, contact, channel, purpose, source, evidence, policy version, captured by, granted time and withdrawal time and reason.
  - Each channel is separate: voice, WhatsApp, SMS and email.
  - A contact has at most one active record per channel.
  - Withdrawn records are kept as evidence.
- The suppression list holds phone numbers (E.164) and emails that are never contacted. Managing it needs `compliance.manage`.
- `checkVoiceCommunication` (in `apps/api/src/automation/guard.ts`) runs before **every** call: manual, campaign and workflow.
  - It runs all of these checks and reports every result: consent, suppression list, Do Not Contact, country rules, local calling window, provider capability, organization permissions, subscription entitlements, provider account status and usage limits.
  - Each check is logged to `compliance_events`.
  - Campaign and workflow calls need an active voice consent record **at the moment of the call**.
  - Manual calls still require the user's confirmation, which is now also stored as a `manual_attestation` consent record.
- `GET /contacts/:id/communication-check` previews the checks for one contact.
- Suggested calling windows (IN, US, GB, AU) are only a starting point. The UI says this is not legal advice. VoxLead does not guarantee legal compliance.

### Campaigns
- Lifecycle: draft → start (or scheduled with `startAt`) → running ⇄ paused → stopped or completed.
- **Adding leads never dials them.** Leads can be added by id, stage, tag or assignee. Only leads the user can see are added (row-level security).
- Each campaign has an agent, line, country, timezone, calling window and days, maximum attempts, retry delay, retry-on outcomes and concurrency.
- The dialer runs in the in-process scheduler (`SCHEDULER_ENABLED`, `SCHEDULER_INTERVAL_MS`):
  - It claims leads with `FOR UPDATE SKIP LOCKED`, so several API instances never dial the same lead twice.
  - It only dials inside the window and up to the campaign's concurrency.
  - "Not right now" blocks (outside the window, usage limit, too many active calls) are retried later. Other blocks skip the lead and record the reasons.
- On simulator lines, calls play out automatically with a deterministic answered, no-answer or busy outcome, so retries can be tested without phones.
- **Emergency stop** (`POST /campaigns/emergency-stop`) stops every campaign in the organization and releases queued leads. It is written to the audit log.

### Workflows
- Database triggers write to an automation outbox:
  - leads: created, updated, stage changed, qualified;
  - calls: completed, missed, failed;
  - appointments: created, canceled.
- Triggers also include an external webhook: `POST /api/v1/webhooks/workflows/:id`.
  - It requires a secret token (`X-VoxLead-Token` header or `?token=`).
  - Only a SHA-256 hash of the token is stored, and the token is shown once.
- WhatsApp and website triggers are listed but disabled until Phases 8 and 9.
- Steps can be actions, delays or conditions with yes/no branches (up to 3 levels deep).
  - Actions: create or update lead, assign, add or remove tag, set stage, create task, notify, AI call, book first free appointment slot, and outgoing HTTPS webhook.
  - Outgoing webhooks are SSRF-protected: they refuse private addresses and do not follow redirects.
- Publishing creates an immutable version (`workflow_versions`), and each execution is pinned to its version.
  - Workflows can be paused, resumed and archived. Archiving cancels waiting runs.
  - Conditions and outgoing webhooks need the `workflow_advanced` feature.
- Executions:
  - The cursor is persisted, so delays resume exactly where they stopped.
  - Failed actions are retried up to 3 times with backoff.
  - Every step is logged.
  - Loop protection: a workflow never re-triggers itself, and chains stop at depth 3.

### Appointments
- Calendars have an owner, timezone, working hours per weekday, slot length and buffer.
- `app.reserve_appointment_slot` locks the calendar row and checks working hours, the past and overlaps **before** an appointment is inserted. **An appointment is "confirmed" only after its slot is reserved**, so double bookings are refused (`SLOT_UNAVAILABLE`).
- Rescheduling reserves the new slot first, then cancels the old appointment with "Rescheduled". The history link is kept in `rescheduled_from`.
- Cancel, completed and no-show statuses are available. A reminder task is created one hour before each appointment.

### Dashboard
- Campaigns page: list, create, detail with lead progress and skip reasons, start, pause, resume, stop, and emergency stop.
- Workflows page: list, builder (actions, delays, nested conditions), publish, pause, resume, webhook URL with a one-time token, and execution log.
- Appointments page: calendars, a booking dialog that only shows real free slots, reschedule, cancel, done and no-show.
- Contact page: consent panel to record or withdraw consent per channel.
- CRM settings: new Suppression list tab.

## Permissions
New permissions:

| Permission | Granted to |
|---|---|
| `campaigns.manage` | owner, admin, manager |
| `workflows.manage` | owner, admin, manager |
| `calendars.manage` | owner, admin, manager |
| `appointments.manage` | owner, admin, manager, sales agent |
| `compliance.manage` | owner, admin |

## Verification (all executed)

| Check | Result |
|---|---|
| `pnpm typecheck` | pass |
| DB tests (PGlite) | 110 passed |
| API tests | 223 passed, including 11 new automation tests |
| Web tests | 53 passed, including 2 new |
| Engine / validation / worker / voice tests | 17 / 18 / 4 / 2 passed |
| `pnpm build` | pass |
| Playwright E2E | 16 passed |

The new API tests cover:
- consent per channel and withdrawal;
- the guard preview;
- suppression blocking a manual call;
- a campaign that does not dial while it is a draft;
- dialing only consented, in-country leads, with skip reasons;
- retry delay;
- pause, edit, resume and emergency stop;
- a workflow with tag, condition, delay and logs;
- paused workflows ignoring events;
- unavailable triggers being refused;
- workflow calls blocked without consent;
- the webhook trigger (bad token gives 403; a valid token creates a lead);
- appointments: reserving, double booking, outside working hours, past slots, slot listing, reschedule history and cancel.

## Not done / limits
- Workflow AI calls use the suggested calling window for the organization's country and default timezone. Leads have no per-lead timezone yet.
- The scheduler runs inside the API process. If the API sleeps (some free hosting tiers do), campaigns pause with it.
- There are no calendar sync integrations (Google or Outlook), and no SMS, WhatsApp or email reminders. Reminders are tasks until Phase 8 messaging.
- Country rules only check that the number's country matches the campaign country. Customers must configure DND/TPS scrubbing and legal rules themselves.

## Next step
Push the migration to the cloud database (needs your approval), then Phase 8.
