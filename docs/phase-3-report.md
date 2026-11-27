# Phase 3 completion report — CRM

Date: 2026-11-27 · Status: **complete, awaiting review.** Phase 4 has not been started.

## 1. What was built

**Database** (`supabase/migrations/20261127000500_crm.sql`)
- Tables: contacts, leads, lead_stages, lead_sources, lead_tags, lead_tag_links, lead_custom_fields,
  lead_custom_values, lead_notes, tasks, activities, lead_scoring_rules, lead_imports. RLS on all.
- Permissions: `leads.read`, `leads.view_all`, `leads.write`, `leads.assign`, `leads.delete`, `leads.import_export`,
  `crm.configure`. Owner/admin: all. Manager: all except configure. **Sales agent: only leads assigned to them**
  (and those contacts/notes/tasks). Viewer: read everything.
- Defaults per organization (trigger + backfill): 9 stages (New → Contacted → Interested → Qualified → Hot →
  Appointment → Converted / Lost / Do Not Contact), 9 sources, 11 scoring rules.
- Duplicate prevention: one live contact per email (case-insensitive) and per E.164 phone per organization.
- **Rule-based scoring** (0–100) recomputed on every change: call outcome, appointment interest, timeline, budget,
  requirements, location, engagement, stage, source, tags. No AI input.
- **Do Not Contact** stage flags the contact `do_not_contact` (for consent checks in later phases).
- Activity history written by triggers (created, imported, stage changed, assigned, call outcome, tags, notes, tasks,
  deleted). Notes and completed tasks count as engagement. Tasks keep `next_follow_up_at` up to date.
- Soft delete only (`delete_leads`, `delete_contact` RPCs). Custom values type-checked in the database.
- Plan gating in the database **and** API: writes need `crm_basic`; custom fields → `custom_fields`;
  stage editing → `custom_pipelines`; scoring rules → `crm_advanced`. **Expired orgs keep read + export access.**

**API** — `/organizations/:orgId/crm/…`: leads (list with search/filters/sort/pagination, create with duplicate
detection, get, update, delete, bulk assign/stage/tag/untag/delete, activities), duplicates check, notes, tasks,
contacts, pipeline (kanban), config, stages (+reorder), sources, tags, custom fields, scoring rules (replace +
rescore), CSV import (1,000 rows/request, per-row errors, skip/update/create modes, tags auto-created) and CSV export
(10,000 rows, formula-injection safe, UTF-8 BOM for Excel). Phones normalized to E.164 with `libphonenumber-js` using
the organization's country.

**Dashboard** — Leads (filters, search, sort, pagination, bulk bar, new-lead dialog with duplicate warning, CSV
import with column mapping, export), Lead detail (qualification form, tags, custom fields, score breakdown, tasks,
notes, activity, attribution/UTM), Pipeline (drag-and-drop kanban + stage menu, "My leads"), Contacts + contact
detail, CRM settings (stages, tags, sources, custom fields, scoring rules).

## 2. Test results (executed 2026-11-27)

| Suite | Result |
|---|---|
| `pnpm test:db` (incl. 15 CRM RLS/scoring/gating tests) | **105 / 105 passed** |
| `pnpm test:api` (incl. 18 CRM tests) | **165 / 165 passed** |
| `pnpm test:web` (incl. 5 CRM page tests) | **42 / 42 passed** |
| Validation / worker / voice-service | **18 / 4 / 2 passed** |
| `pnpm test:e2e` | **16 / 16 passed** |
| `pnpm typecheck` (7 packages); builds of api, worker, dashboard | **passed** |

Total: **336 Vitest tests + 16 Playwright runs, all passing.**

## 3. Known limitations
- **Not applied to the cloud database yet** (billing + CRM migrations need your approval).
- Search uses `LIKE` on a lowercased text column — fine for thousands of leads; add `pg_trgm` indexes at scale.
- Pipeline shows the top 50 leads per stage (with a link to the rest).
- No contact merge tool yet; duplicates are prevented, not merged.
- Imports larger than 1,000 rows are sent in chunks by the browser; each chunk is its own transaction.
- Consent records per channel (voice/WhatsApp/SMS/email) arrive with campaigns (Phase 7); Phase 3 stores only the
  Do Not Contact flag.
- Data-retention/deletion policies (configurable purge) are not built yet; everything is soft-deleted.

## 4. Decisions to confirm
1. Sales agents see only assigned leads (plus contacts they created).
2. Default scoring rules and points (editable per organization).
3. Plan mapping: CRM on all plans; custom fields + scoring editing from Growth; custom pipelines from Business.
