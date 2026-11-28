# Phase 8 report — Messaging, lead sources, public API

Status: complete, awaiting review. Migration `20261128000300_messaging_lead_sources.sql` is **not yet applied to the cloud database**. It depends on the Phase 7 migration, which must be applied first.

## What was built

### Messaging (WhatsApp, SMS, email)
- Messages are sent through the customer's **own** accounts: WhatsApp Cloud API, Twilio SMS, and SendGrid email.
  - The VoxLead Simulator sends all three channels for testing; nothing leaves VoxLead.
  - Providers bill the customer's account directly. VoxLead never pays for or resells usage.
- Conversations and messages are stored per contact, channel and account. Inbound WhatsApp and SMS create the contact and lead if they are new (source "WhatsApp", or "Other" for SMS).
- **The message check runs before every send**, from the inbox or from a workflow, and every decision is logged to `compliance_events`. It checks:
  - **Consent for that channel:** a voice consent does not cover SMS or WhatsApp. One exception: a reply to the contact's own message within 24 hours (WhatsApp/SMS) is allowed, unless they opted out since.
  - The suppression list, Do Not Contact, and a valid address.
  - **The WhatsApp 24-hour window:** free text only within 24 hours of the contact's last message; otherwise an approved template is required.
  - Provider capability, the `messages.send` permission, the plan feature (WhatsApp needs `whatsapp_integration`), and the account status.
- **Opt-outs:**
  - Replying STOP (or UNSUBSCRIBE, CANCEL, END, QUIT, OPT OUT) withdraws that channel's consent and adds the number to the suppression list.
  - Every email carries a one-click unsubscribe link (RFC 8058). The link page asks for confirmation, so link scanners cannot unsubscribe people.
- **Delivery receipts:**
  - WhatsApp statuses (sent, delivered, read, failed) and Twilio SMS status callbacks update the message.
  - Status only moves forward.
  - Duplicate webhooks are ignored, using the provider's message id.
- **Templates:**
  - SMS and email templates are created in VoxLead and can use `{{first_name}}`, `{{last_name}}`, `{{name}}` and `{{company}}`.
  - WhatsApp templates are **synced** from the customer's WhatsApp Business Account (approved ones only). The customer sets how each `{{n}}` parameter is filled; the approved text itself cannot be edited.

### Lead sources
- **Meta lead ads:**
  - The signed `leadgen` webhook arrives; the answers are read from the Graph API with the customer's Page token.
  - A lead is created with source `meta_ads` and UTM fields. Unknown questions are kept in the lead's requirements.
- **Google Ads lead forms:**
  - The webhook is checked against the customer's `google_key`.
  - Test leads are flagged "(test)".
- Both are idempotent per submission id. Re-submissions by an existing open lead are linked to it ("duplicate") and logged on its timeline.
- **Form leads are never called or messaged automatically**, and no consent record is created from a form submission.
- Integrations shows each account's webhook URL, setup steps and recent submissions.

### Workflows
- New triggers: **WhatsApp message received** and **SMS received**.
- New actions: **Send WhatsApp / SMS / email**. These run between transactions like calls, and pass the full message check **at the moment they run**.
- Fix: a newly published workflow no longer reacts to events that happened before it was first published. Before this, it could message older leads that were still waiting in the queue.

### Public API
- `POST /api/v1/public/leads` (scope `leads:write`):
  - Creates a lead with source `api`.
  - Optional `consents[]` records consent evidence per channel (source `api`).
  - Returns 409 with `leadId` when the contact already has an open lead.
- `GET /api/v1/public/leads` (paged, `updatedSince`) and `GET /api/v1/public/leads/:id` (scope `leads:read`).
- **API keys:**
  - Sent as `Authorization: Bearer vxk_…` or `X-Api-Key`.
  - Shown once and stored as a SHA-256 hash.
  - Scoped, revocable, with optional expiry, a per-key rate limit and audit-logged creation and revocation.
  - Require the `api_access` plan feature; only owners and admins can create or revoke them.
- Documented in the OpenAPI spec (`/api/docs`, tag "Public API").

### Dashboard
- **Messages page:**
  - The inbox, filterable by channel, with message threads and delivery status.
  - The composer shows the WhatsApp reply window and asks for a template when the window is closed.
  - A new-message dialog: choose a lead, channel, account and template or text.
  - The exact check that blocked a message is shown.
- **Templates tab:** create SMS and email templates, sync WhatsApp templates and set their parameters.
- **Settings → API keys:** create a key (shown once), see the prefix and last use, revoke.
- **Workflow builder:** the send-WhatsApp, SMS and email actions.
- **Integrations:** WhatsApp, Meta, Google and SendGrid are now connectable; each shows its webhook URL and setup steps; lead sources show recent submissions; Twilio numbers show the SMS webhook URL.
- Connecting WhatsApp, Meta or Google needs the matching plan feature.

## Permissions

| Permission | Granted to |
|---|---|
| `messages.read`, `messages.send` | owner, admin, manager, sales agent |
| `api_keys.manage` | owner, admin |

Sales agents only see conversations of leads they can see (row-level security).

## Verification (all executed)

| Check | Result |
|---|---|
| `pnpm typecheck` | pass |
| DB tests (PGlite) | 110 passed (role and permission mapping updated) |
| API tests | 234 passed, including 11 new messaging tests |
| Web tests | 56 passed, including 3 new |
| Engine / validation / worker / voice tests | 17 / 18 / 4 / 2 passed |
| `pnpm build` | pass |
| Playwright E2E | 16 passed |

The new API tests cover:
- an SMS blocked without SMS consent (voice consent doesn't count), then sent with consent;
- row-level security for sales agents;
- email unsubscribe (a bad token is refused, the address is suppressed and email consent withdrawn);
- WhatsApp:
  - webhook verification;
  - a bad signature giving 403 and a duplicate inbound ignored;
  - a reply inside 24 hours without a consent record;
  - receipts moving forward only;
  - free text blocked after 24 hours;
  - template sync (approved only) and a template send with consent;
  - STOP opt-out;
- Twilio SMS inbound signature;
- a workflow SMS blocked without consent, and only events after publishing triggering it;
- Meta lead ads: a signed lead created once, with no calls or messages;
- Google lead forms: key check, test flag, idempotent;
- the public API:
  - keys shown once and never listed;
  - 401 without a key, 409 for a duplicate, 403 for the wrong scope, 401 after revoking;
  - consent evidence recorded;
  - keys never reaching another organization's leads.

## Not done / limits
- **Meta setup is token-based, not OAuth.** The customer connects with their own Page or System User token and app secret. "Login with Facebook" (Embedded Signup) needs VoxLead's own Meta app with App Review, which is a business step outside this codebase.
- **Google** delivers leads by webhook only; there is no Google Ads API (OAuth) sync.
- **Plivo/Exotel SMS** and other email providers are not wired; SMS uses Twilio and email uses SendGrid.
- **Inbound email** (replies) and SendGrid delivery events are not processed. Email shows "sent" once SendGrid accepts it.
- **Media** (images, documents) is not sent. Inbound media appears as `[image]` and similar.
- **Rate limits** for the public API and webhooks are per process, so a Redis store is needed when scaling out.
- **Appointment reminders** are still tasks; a reminder workflow can now send a WhatsApp template or SMS instead.
- STOP handling covers common English keywords. Customers must configure provider-side opt-out (e.g. Twilio Advanced Opt-Out) and DLT registration in India themselves.
- Not tested against real providers: there are no live accounts here, so adapters are tested against stubbed responses that match the documented formats. Test with sandbox accounts before going live.
- VoxLead does not guarantee legal compliance.

## Next step
Apply the Phase 7 and Phase 8 migrations to the cloud database (needs your approval), then Phase 9.
