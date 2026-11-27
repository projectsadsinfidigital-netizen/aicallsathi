# Phase 4 completion report — AI Agent Studio

Date: 2026-11-27 · Status: **complete, awaiting review.** Phase 5 has not been started.

## 1. What was built

**Database** (`supabase/migrations/20261127000600_agents.sql`)
- Tables: agents (editable draft config), agent_versions (immutable), agent_knowledge_documents, agent_test_runs. RLS on all.
- Permissions: `agents.read` (everyone), `agents.manage` (owner/admin/manager), `agents.publish` (owner/admin).
- Publishing only via `publish_agent_version` (versions can't be inserted/edited directly; users can't set an agent
  "published" themselves). Rollback publishes an old config as the newest version (linear history).
- Plan limits in the database: `ai_agent_basic` to create, `ai_agent_multiple` + `ai_agents` limit (Starter 1, Growth 5,
  Business 20). Archived agents don't count. Test runs are private to their creator (publishers see all).
- Audit log: agent created / published / archived / restored.

**Agent engine** (`packages/agent-engine`, no network access, reusable by the voice engine in Phase 6)
- **Mock conversation engine** (deterministic, rule-based): greeting + AI disclosure + recording disclosure first;
  asks qualification questions one at a time (skipping what the caller already said); answers questions **only from
  approved FAQs/knowledge** — price/availability/policy questions need knowledge that actually covers that topic,
  otherwise "our team will confirm"; immediate opt-out ("don't call me"); human handoff (or callback promise);
  appointment offer and time capture; max-duration cut-off.
- **Structured extraction**: intent, budget (₹/lakh/crore/$/k), location, requirements, timeline, objections,
  appointment interest, qualification answers, callback time, next action, lead temperature, summary,
  unanswered questions, handoff.
- **9 templates** (real estate, gym, education, automobile, insurance, appointment booking, customer support, sales
  qualification, renewal reminders). They contain no prices/offers/policies.
- **Compiled system prompt** for real LLMs (Phase 6) with non-negotiable guardrails appended last.

**API** — `/organizations/:orgId/agents`: templates, list/create/get/update, clone, archive/restore, publish (blocked
with a problem list if greeting, AI disclosure, recording disclosure, closing or handoff message is missing),
versions, rollback, preview, knowledge CRUD, test runs (start draft/published, message, end) and
**apply-to-lead** (copies extraction into a CRM lead and adds a note marked SIMULATED).

**Dashboard** — AI Agent Studio list (template picker), agent editor (Setup, Conversation, Qualification,
Knowledge & FAQs, Rules & disclosures, Versions with rollback, Preview), test chat with live extraction panel.

## 2. Test results (executed 2026-11-27)

| Suite | Result |
|---|---|
| `pnpm test:db` (incl. 5 agent tests) | **110 / 110 passed** |
| `pnpm test:api` (incl. 16 agent tests) | **181 / 181 passed** |
| `pnpm test:web` (incl. 3 agent page tests) | **45 / 45 passed** |
| agent-engine / validation / worker / voice-service | **17 / 18 / 4 / 2 passed** |
| `pnpm test:e2e` | **16 / 16 passed** |
| `pnpm typecheck` (8 packages); builds of api, worker, dashboard | **passed** |

Total: **377 Vitest tests + 16 Playwright runs, all passing.** Tests found and fixed two real guardrail bugs:
"stop calling me" wasn't recognized as an opt-out, and a price question could be "answered" with knowledge that
only mentioned the product.

## 3. Known limitations
- **No real AI or voice provider yet** — tests use the rule-based mock engine (clearly labelled). Real models
  (Sarvam etc., customer-owned accounts) arrive with Phases 5–6; the compiled prompt is ready for them.
- The mock engine's understanding is keyword/regex based (English-centric; a few Hindi yes/no words).
- Knowledge is plain text only (no PDF/website import yet); retrieval is keyword overlap, not embeddings.
- Voice lists for real providers come from the provider once connected (Phase 5).
- Templates live in code; organization-defined custom templates are not supported yet.
- **Migration not applied to the cloud database yet** (needs approval).
