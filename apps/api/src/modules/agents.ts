import {
  AGENT_TEMPLATES,
  buildExtraction,
  buildKnowledge,
  compileSystemPrompt,
  getTemplate,
  personalize,
  replyTo,
  startConversation,
  type EngineState,
} from '@voxlead/agent-engine';
import type { Queryable } from '@voxlead/database';
import type {
  AgentConfig,
  AgentDTO,
  AgentSummaryDTO,
  AgentVersionDTO,
  ConversationExtraction,
  KnowledgeDocumentDTO,
  TestRunDTO,
  TranscriptTurn,
} from '@voxlead/shared-types';
import {
  agentConfigSchema,
  applyTestRunSchema,
  createAgentSchema,
  knowledgeDocumentSchema,
  publishAgentSchema,
  publishProblems,
  rollbackAgentSchema,
  startTestRunSchema,
  testMessageSchema,
  updateAgentSchema,
  updateKnowledgeDocumentSchema,
  type UpdateLeadInput,
} from '@voxlead/validation';
import { z } from 'zod';
import { updateLead } from '../crm/service.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute } from '../http/route.js';

const B = '/organizations/:orgId/agents';
const FEATURE = { feature: 'ai_agent_basic' } as const;
type Row = Record<string, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const parseConfig = (raw: unknown): AgentConfig => agentConfigSchema.parse(raw ?? {}) as AgentConfig;

const AGENT_SELECT = `
  select a.*, v.version as current_version, v.config as published_config,
         (select count(*) from public.agent_knowledge_documents d where d.agent_id = a.id and d.archived_at is null)::int as knowledge_count
    from public.agents a left join public.agent_versions v on v.id = a.current_version_id`;

function toSummary(r: Row): AgentSummaryDTO {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    industry: r.industry,
    purpose: r.purpose,
    status: r.status,
    templateKey: r.template_key,
    currentVersion: r.current_version ?? null,
    hasUnpublishedChanges: !r.published_config || JSON.stringify(parseConfig(r.draft_config)) !== JSON.stringify(parseConfig(r.published_config)),
    updatedAt: iso(r.updated_at)!,
    createdAt: iso(r.created_at)!,
  };
}

async function loadAgent(tx: Queryable, orgId: string, agentId: string): Promise<AgentDTO> {
  const { rows } = await tx.query<Row>(`${AGENT_SELECT} where a.organization_id = $1 and a.id = $2`, [orgId, agentId]);
  const r = rows[0];
  if (!r) throw fail(404, 'AGENT_NOT_FOUND');
  return {
    ...toSummary(r),
    draftConfig: parseConfig(r.draft_config),
    publishedConfig: r.published_config ? parseConfig(r.published_config) : null,
    knowledgeCount: r.knowledge_count,
  };
}

async function orgName(tx: Queryable, orgId: string) {
  return (await tx.query<{ name: string }>(`select name from public.organizations where id = $1`, [orgId])).rows[0]?.name ?? 'our business';
}

async function knowledgeDocs(tx: Queryable, agentId: string) {
  return (
    await tx.query<{ title: string; content: string }>(
      `select title, content from public.agent_knowledge_documents where agent_id = $1 and archived_at is null order by created_at`,
      [agentId],
    )
  ).rows;
}

function toRun(r: Row): TestRunDTO {
  return {
    id: r.id,
    agentId: r.agent_id,
    version: r.version ?? null,
    engine: 'mock',
    status: r.status,
    transcript: r.transcript ?? [],
    extraction: r.extraction,
    appliedLeadId: r.applied_lead_id,
    createdAt: iso(r.created_at)!,
    endedAt: iso(r.ended_at),
  };
}

const RUN_SELECT = `select r.*, v.version from public.agent_test_runs r left join public.agent_versions v on v.id = r.version_id`;

async function loadRun(tx: Queryable, orgId: string, agentId: string, runId: string) {
  const { rows } = await tx.query<Row>(`${RUN_SELECT} where r.organization_id = $1 and r.agent_id = $2 and r.id = $3`, [orgId, agentId, runId]);
  if (!rows[0]) throw fail(404, 'TEST_RUN_NOT_FOUND');
  return rows[0];
}

/** Maps a (simulated) extraction to CRM lead fields. Never marks a real contact Do Not Contact from a simulation. */
export function extractionToLeadPatch(e: ConversationExtraction): UpdateLeadInput {
  const patch: Record<string, unknown> = {};
  if (e.budget) {
    patch.budgetAmount = e.budget.amount;
    if (e.budget.currency) patch.budgetCurrency = e.budget.currency;
  }
  if (e.location) patch.location = e.location.slice(0, 200);
  if (e.requirements) patch.requirements = e.requirements.slice(0, 2000);
  if (e.timeline !== 'unknown') patch.purchaseTimeline = e.timeline;
  if (e.appointmentInterest !== null) patch.appointmentInterest = e.appointmentInterest;
  const outcome = { interested: 'interested', not_interested: 'not_interested', callback: 'callback_requested' }[e.intent as string];
  if (outcome) patch.lastCallOutcome = outcome;
  return patch as UpdateLeadInput;
}

export const agentRoutes = [
  defineRoute({
    method: 'get',
    path: `${B}/templates`,
    summary: 'Starter templates (no business facts included)',
    tag: 'AI agents',
    permission: 'agents.read',
    responses: { 200: 'AgentTemplateDTO[]' },
    handler: async ({ asUser, org }) => {
      const name = await asUser((tx) => orgName(tx, org.id));
      return { data: AGENT_TEMPLATES.map((t) => ({ ...t, config: personalize(t.config, name) })) };
    },
  }),
  defineRoute({
    method: 'get',
    path: B,
    summary: 'List agents',
    tag: 'AI agents',
    permission: 'agents.read',
    query: z.object({ status: z.enum(['draft', 'published', 'archived', 'active', 'all']).default('active') }),
    responses: { 200: 'AgentSummaryDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const filter = query.status === 'all' ? '' : query.status === 'active' ? `and a.status <> 'archived'` : `and a.status = $2`;
      const params = query.status === 'all' || query.status === 'active' ? [org.id] : [org.id, query.status];
      const { rows } = await asUser((tx) => tx.query<Row>(`${AGENT_SELECT} where a.organization_id = $1 ${filter} order by a.updated_at desc`, params));
      return { data: rows.map(toSummary) };
    },
  }),
  defineRoute({
    method: 'post',
    path: B,
    summary: 'Create an agent (blank or from a template)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    body: createAgentSchema,
    responses: { 201: 'AgentDTO', 402: 'Plan limit', 404: 'Unknown template' },
    handler: async ({ asUser, org, body }) => {
      const agent = await asUser(async (tx) => {
        const template = body.templateKey ? getTemplate(body.templateKey) : undefined;
        if (body.templateKey && !template) throw fail(404, 'NOT_FOUND');
        const config = template ? personalize(template.config, await orgName(tx, org.id)) : parseConfig({});
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.agents (organization_id, name, description, industry, purpose, template_key, draft_config)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning id`,
          [org.id, body.name, body.description ?? template?.description ?? null, body.industry ?? template?.industry ?? null, body.purpose ?? template?.purpose ?? null, template?.key ?? null, JSON.stringify(config)],
        );
        return loadAgent(tx, org.id, rows[0]!.id);
      });
      return { status: 201, data: agent };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/:agentId`,
    summary: 'Agent with draft and published configuration',
    tag: 'AI agents',
    permission: 'agents.read',
    responses: { 200: 'AgentDTO' },
    handler: async ({ asUser, org, params }) => ({ data: await asUser((tx) => loadAgent(tx, org.id, params.agentId!)) }),
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/:agentId`,
    summary: 'Save the draft (details and/or configuration)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    body: updateAgentSchema,
    responses: { 200: 'AgentDTO', 409: 'Archived' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        const current = await loadAgent(tx, org.id, params.agentId!);
        if (current.status === 'archived') throw fail(409, 'AGENT_ARCHIVED');
        const sets: string[] = [];
        const values: unknown[] = [org.id, params.agentId];
        const set = (col: string, v: unknown, cast = '') => {
          values.push(v);
          sets.push(`${col} = $${values.length}${cast}`);
        };
        for (const k of ['name', 'description', 'industry', 'purpose'] as const) if (body[k] !== undefined) set(k, body[k]);
        if (body.config) set('draft_config', JSON.stringify(body.config), '::jsonb');
        await tx.query(`update public.agents set ${sets.join(', ')} where organization_id = $1 and id = $2`, values);
        return loadAgent(tx, org.id, params.agentId!);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/clone`,
    summary: 'Clone an agent (draft config and knowledge)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    responses: { 201: 'AgentDTO', 402: 'Plan limit' },
    handler: async ({ asUser, org, params }) => {
      const agent = await asUser(async (tx) => {
        const src = await loadAgent(tx, org.id, params.agentId!);
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.agents (organization_id, name, description, industry, purpose, template_key, draft_config)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning id`,
          [org.id, `${src.name} (copy)`.slice(0, 80), src.description, src.industry, src.purpose, src.templateKey, JSON.stringify(src.draftConfig)],
        );
        await tx.query(
          `insert into public.agent_knowledge_documents (organization_id, agent_id, title, content)
           select organization_id, $2, title, content from public.agent_knowledge_documents where agent_id = $1 and archived_at is null`,
          [src.id, rows[0]!.id],
        );
        return loadAgent(tx, org.id, rows[0]!.id);
      });
      return { status: 201, data: agent };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/archive`,
    summary: 'Archive an agent (keeps versions and history)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    responses: { 200: 'AgentDTO' },
    handler: async ({ asUser, org, params }) => ({
      data: await asUser(async (tx) => {
        await tx.query(`update public.agents set status = 'archived' where organization_id = $1 and id = $2`, [org.id, params.agentId]);
        return loadAgent(tx, org.id, params.agentId!);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/restore`,
    summary: 'Restore an archived agent (counts toward the plan limit)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    responses: { 200: 'AgentDTO', 402: 'Plan limit' },
    handler: async ({ asUser, org, params }) => ({
      data: await asUser(async (tx) => {
        await tx.query(`update public.agents set status = 'draft' where organization_id = $1 and id = $2 and status = 'archived'`, [org.id, params.agentId]);
        return loadAgent(tx, org.id, params.agentId!);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/publish`,
    summary: 'Publish the draft as a new version',
    tag: 'AI agents',
    permission: 'agents.publish',
    requireActiveOrg: true,
    billing: FEATURE,
    body: publishAgentSchema,
    responses: { 200: 'AgentDTO', 422: 'AGENT_NOT_READY (details.problems)' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        const agent = await loadAgent(tx, org.id, params.agentId!);
        if (agent.status === 'archived') throw fail(409, 'AGENT_ARCHIVED');
        const problems = publishProblems(agent.draftConfig);
        if (problems.length) throw fail(422, 'AGENT_NOT_READY', { problems });
        await tx.query(`select public.publish_agent_version($1, $2::jsonb, $3)`, [agent.id, JSON.stringify(agent.draftConfig), body.changeNote ?? null]);
        return loadAgent(tx, org.id, agent.id);
      }),
    }),
  }),
  defineRoute({
    method: 'get',
    path: `${B}/:agentId/versions`,
    summary: 'Version history',
    tag: 'AI agents',
    permission: 'agents.read',
    responses: { 200: 'AgentVersionDTO[]' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(
          `select v.*, p.full_name, p.email from public.agent_versions v left join public.profiles p on p.id = v.published_by
            where v.organization_id = $1 and v.agent_id = $2 order by v.version desc`,
          [org.id, params.agentId],
        ),
      );
      return {
        data: rows.map(
          (v): AgentVersionDTO => ({
            id: v.id,
            version: v.version,
            changeNote: v.change_note,
            rolledBackFrom: v.rolled_back_from,
            publishedBy: v.published_by ? { id: v.published_by, name: v.full_name, email: v.email } : null,
            publishedAt: iso(v.published_at)!,
            config: parseConfig(v.config),
          }),
        ),
      };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/rollback`,
    summary: 'Roll back: publish an earlier version again as the newest version',
    tag: 'AI agents',
    permission: 'agents.publish',
    requireActiveOrg: true,
    billing: FEATURE,
    body: rollbackAgentSchema,
    responses: { 200: 'AgentDTO', 404: 'Version not found' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        const { rows } = await tx.query<{ config: unknown }>(
          `select config from public.agent_versions where organization_id = $1 and agent_id = $2 and version = $3`,
          [org.id, params.agentId, body.version],
        );
        if (!rows[0]) throw fail(404, 'VERSION_NOT_FOUND');
        await tx.query(`select public.publish_agent_version($1, $2::jsonb, $3, $4)`, [
          params.agentId,
          JSON.stringify(parseConfig(rows[0].config)),
          body.changeNote ?? `Rolled back to version ${body.version}`,
          body.version,
        ]);
        return loadAgent(tx, org.id, params.agentId!);
      }),
    }),
  }),
  defineRoute({
    method: 'get',
    path: `${B}/:agentId/preview`,
    summary: 'Compiled system prompt and opening lines for the draft',
    tag: 'AI agents',
    permission: 'agents.read',
    query: z.object({ target: z.enum(['draft', 'published']).default('draft') }),
    responses: { 200: '{ systemPrompt, opening, problems }' },
    handler: async ({ asUser, org, params, query }) => ({
      data: await asUser(async (tx) => {
        const agent = await loadAgent(tx, org.id, params.agentId!);
        const config = query.target === 'published' ? agent.publishedConfig : agent.draftConfig;
        if (!config) throw fail(409, 'NO_PUBLISHED_VERSION');
        return {
          systemPrompt: compileSystemPrompt(agent, config, await knowledgeDocs(tx, agent.id)),
          opening: startConversation(config).turns,
          problems: publishProblems(config),
        };
      }),
    }),
  }),

  // ---------------------------------------------------------------- knowledge
  defineRoute({
    method: 'get',
    path: `${B}/:agentId/knowledge`,
    summary: 'Approved knowledge documents',
    tag: 'AI agents',
    permission: 'agents.read',
    responses: { 200: 'KnowledgeDocumentDTO[]' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(`select * from public.agent_knowledge_documents where organization_id = $1 and agent_id = $2 order by created_at`, [org.id, params.agentId]),
      );
      return {
        data: rows.map((d): KnowledgeDocumentDTO => ({ id: d.id, title: d.title, content: d.content, archived: !!d.archived_at, createdAt: iso(d.created_at)!, updatedAt: iso(d.updated_at)! })),
      };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/knowledge`,
    summary: 'Add an approved knowledge document (plain text)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    body: knowledgeDocumentSchema,
    responses: { 201: 'KnowledgeDocumentDTO' },
    handler: async ({ asUser, org, params, body }) => {
      const { rows } = await asUser((tx) =>
        tx.query<Row>(
          `insert into public.agent_knowledge_documents (organization_id, agent_id, title, content) values ($1, $2, $3, $4) returning *`,
          [org.id, params.agentId, body.title, body.content],
        ),
      );
      const d = rows[0]!;
      return { status: 201, data: { id: d.id, title: d.title, content: d.content, archived: false, createdAt: iso(d.created_at), updatedAt: iso(d.updated_at) } };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/:agentId/knowledge/:documentId`,
    summary: 'Edit or archive a knowledge document',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    body: updateKnowledgeDocumentSchema,
    responses: { 204: 'Updated', 404: 'Not found' },
    handler: async ({ asUser, org, params, body }) => {
      const sets: string[] = [];
      const values: unknown[] = [org.id, params.agentId, params.documentId];
      if (body.title !== undefined) values.push(body.title), sets.push(`title = $${values.length}`);
      if (body.content !== undefined) values.push(body.content), sets.push(`content = $${values.length}`);
      if (body.archived !== undefined) sets.push(`archived_at = ${body.archived ? 'coalesce(archived_at, now())' : 'null'}`);
      const { rows } = await asUser((tx) =>
        tx.query(`update public.agent_knowledge_documents set ${sets.join(', ')} where organization_id = $1 and agent_id = $2 and id = $3 returning id`, values),
      );
      if (!rows[0]) throw fail(404, 'NOT_FOUND');
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/:agentId/knowledge/:documentId`,
    summary: 'Delete a knowledge document',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    responses: { 204: 'Deleted' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) =>
        tx.query(`delete from public.agent_knowledge_documents where organization_id = $1 and agent_id = $2 and id = $3 returning id`, [org.id, params.agentId, params.documentId]),
      );
      if (!rows[0]) throw fail(404, 'NOT_FOUND');
    },
  }),

  // ---------------------------------------------------------------- test runs (mock engine)
  defineRoute({
    method: 'get',
    path: `${B}/:agentId/test-runs`,
    summary: 'Your recent test conversations',
    tag: 'AI agents',
    permission: 'agents.manage',
    responses: { 200: 'TestRunDTO[]' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) => tx.query<Row>(`${RUN_SELECT} where r.organization_id = $1 and r.agent_id = $2 order by r.created_at desc limit 20`, [org.id, params.agentId]));
      return { data: rows.map(toRun) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/test-runs`,
    summary: 'Start a SIMULATED test conversation (mock engine; no AI provider, no real call)',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    billing: FEATURE,
    body: startTestRunSchema,
    responses: { 201: 'TestRunDTO', 409: 'Not published' },
    handler: async ({ asUser, org, params, body }) => {
      const run = await asUser(async (tx) => {
        const agent = await loadAgent(tx, org.id, params.agentId!);
        const config = body.target === 'published' ? agent.publishedConfig : agent.draftConfig;
        if (!config) throw fail(409, 'NO_PUBLISHED_VERSION');
        const versionId = body.target === 'published' ? ((await tx.query<{ current_version_id: string }>(`select current_version_id from public.agents where id = $1`, [agent.id])).rows[0]?.current_version_id ?? null) : null;
        const { turns, state } = startConversation(config);
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.agent_test_runs (organization_id, agent_id, version_id, config, transcript, state, extraction)
           values ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb) returning id`,
          [org.id, agent.id, versionId, JSON.stringify(config), JSON.stringify(turns), JSON.stringify(state), JSON.stringify(buildExtraction(config, state))],
        );
        return loadRun(tx, org.id, agent.id, rows[0]!.id);
      });
      return { status: 201, data: toRun(run) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/test-runs/:runId/messages`,
    summary: 'Say something as the caller; returns the updated conversation and extraction',
    tag: 'AI agents',
    permission: 'agents.manage',
    requireActiveOrg: true,
    body: testMessageSchema,
    responses: { 200: 'TestRunDTO', 409: 'Ended' },
    handler: async ({ asUser, org, params, body }) => {
      const run = await asUser(async (tx) => {
        const r = await loadRun(tx, org.id, params.agentId!, params.runId!);
        if (r.status !== 'active') throw fail(409, 'TEST_RUN_ENDED');
        const config = parseConfig(r.config);
        const knowledge = buildKnowledge(config, await knowledgeDocs(tx, params.agentId!));
        const now = new Date().toISOString();
        const result = replyTo(config, knowledge, r.state as EngineState, body.text, now);
        const transcript: TranscriptTurn[] = [...(r.transcript ?? []), { role: 'caller', text: body.text, at: now }, ...result.turns];
        await tx.query(
          `update public.agent_test_runs set transcript = $2::jsonb, state = $3::jsonb, extraction = $4::jsonb,
                  status = $5, ended_at = case when $5 = 'completed' then now() else ended_at end
            where id = $1`,
          [r.id, JSON.stringify(transcript), JSON.stringify(result.state), JSON.stringify(buildExtraction(config, result.state)), result.state.ended ? 'completed' : 'active'],
        );
        return loadRun(tx, org.id, params.agentId!, r.id);
      });
      return { data: toRun(run) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/test-runs/:runId/end`,
    summary: 'End a test conversation',
    tag: 'AI agents',
    permission: 'agents.manage',
    responses: { 200: 'TestRunDTO' },
    handler: async ({ asUser, org, params }) => ({
      data: toRun(
        await asUser(async (tx) => {
          await tx.query(`update public.agent_test_runs set status = 'completed', ended_at = coalesce(ended_at, now()) where organization_id = $1 and agent_id = $2 and id = $3`, [
            org.id,
            params.agentId,
            params.runId,
          ]);
          return loadRun(tx, org.id, params.agentId!, params.runId!);
        }),
      ),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/:agentId/test-runs/:runId/apply-to-lead`,
    summary: 'Copy the extraction into a CRM lead and add the summary as a note (marked SIMULATED)',
    tag: 'AI agents',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: { feature: 'crm_basic' },
    body: applyTestRunSchema,
    responses: { 200: 'TestRunDTO', 404: 'Lead or run not found' },
    handler: async ({ asUser, org, params, body }) => {
      const run = await asUser(async (tx) => {
        const r = await loadRun(tx, org.id, params.agentId!, params.runId!);
        const extraction = r.extraction as ConversationExtraction;
        const patch = extractionToLeadPatch(extraction);
        if (Object.keys(patch).length) await updateLead(tx, org.id, body.leadId, patch);
        else if (!(await tx.query(`select 1 from public.leads where organization_id = $1 and id = $2 and deleted_at is null`, [org.id, body.leadId])).rows[0]) {
          throw fail(404, 'LEAD_NOT_FOUND');
        }
        await tx.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, $3)`, [
          org.id,
          body.leadId,
          `[SIMULATED test conversation — not a real call]\n${extraction.summary}\nNext action: ${extraction.nextAction.replace(/_/g, ' ')} · Temperature: ${extraction.leadTemperature}`,
        ]);
        await tx.query(`update public.agent_test_runs set applied_lead_id = $2 where id = $1`, [r.id, body.leadId]);
        return loadRun(tx, org.id, params.agentId!, r.id);
      });
      return { data: toRun(run) };
    },
  }),
];
