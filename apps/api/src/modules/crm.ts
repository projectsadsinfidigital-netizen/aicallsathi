import type { Queryable } from '@voxlead/database';
import type { ContactDTO, DuplicateMatchDTO } from '@voxlead/shared-types';
import {
  bulkLeadActionSchema,
  contactInputSchema,
  contactListQuerySchema,
  createCustomFieldSchema,
  createLeadSchema,
  createSourceSchema,
  createStageSchema,
  createTaskSchema,
  duplicateQuerySchema,
  importLeadsSchema,
  leadListQuerySchema,
  normalizePhone,
  noteSchema,
  reorderSchema,
  replaceScoringRulesSchema,
  tagSchema,
  taskListQuerySchema,
  updateCustomFieldSchema,
  updateLeadSchema,
  updateNoteSchema,
  updateSourceSchema,
  updateStageSchema,
  updateTagSchema,
  updateTaskSchema,
} from '@voxlead/validation';
import { z } from 'zod';
import {
  exportLeadRows,
  getConfig,
  getLead,
  getPipeline,
  listActivities,
  listLeads,
  listNotes,
  TASK_SELECT,
  toContact,
  toTask,
} from '../crm/queries.js';
import { createLead, exportLeadsCsv, importLeads, orgCountry, updateContact, updateLead } from '../crm/service.js';
import { HttpError, messageFor } from '../http/errors.js';
import { defineRoute } from '../http/route.js';

const B = '/organizations/:orgId/crm';
/** CRM writes need the plan feature (also enforced by RLS); reads stay available after expiry. */
const WRITE = { feature: 'crm_basic' } as const;
const notFound = (code: string) => new HttpError(404, code, messageFor(code));

async function leadOr404(tx: Queryable, orgId: string, leadId: string) {
  const lead = await getLead(tx, orgId, leadId);
  if (!lead) throw notFound('LEAD_NOT_FOUND');
  return lead;
}

/** Generic partial UPDATE for configuration tables. */
async function patchRow(tx: Queryable, table: string, orgId: string, id: string, fields: Record<string, unknown>, columns: Record<string, string>) {
  const sets: string[] = [];
  const values: unknown[] = [orgId, id];
  for (const [key, column] of Object.entries(columns)) {
    if (fields[key] === undefined) continue;
    values.push(fields[key]);
    sets.push(`${column} = $${values.length}`);
  }
  if ('archived' in fields) {
    sets.push(`archived_at = ${fields.archived ? 'coalesce(archived_at, now())' : 'null'}`);
  }
  const { rows } = await tx.query(`update public.${table} set ${sets.join(', ')} where organization_id = $1 and id = $2 returning id`, values);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND_OR_NOT_ALLOWED', messageFor('NOT_FOUND_OR_NOT_ALLOWED'));
}

export const crmRoutes = [
  // ---------------------------------------------------------------- leads
  defineRoute({
    method: 'get',
    path: `${B}/leads`,
    summary: 'Search and filter leads (sales agents see only their assigned leads)',
    tag: 'CRM',
    permission: 'leads.read',
    query: leadListQuerySchema,
    responses: { 200: 'LeadPageDTO' },
    handler: async ({ asUser, org, query }) => ({ data: await asUser((tx) => listLeads(tx, org.id, query)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/leads`,
    summary: 'Create a lead (finds or creates the contact; detects duplicates)',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: createLeadSchema,
    responses: { 201: 'LeadDTO', 409: 'DUPLICATE_LEAD (details.leadId) / DUPLICATE_CONTACT', 422: 'Validation' },
    handler: async ({ asUser, org, body }) => ({
      status: 201,
      data: await asUser(async (tx) => leadOr404(tx, org.id, await createLead(tx, org.id, body))),
    }),
  }),
  defineRoute({
    method: 'get',
    path: `${B}/leads/export`,
    summary: 'Export leads matching the filters as CSV (max 10,000 rows)',
    tag: 'CRM',
    permission: 'leads.import_export',
    query: leadListQuerySchema.partial(),
    responses: { 200: 'text/csv' },
    handler: async ({ asUser, org, query }) => {
      const body = await asUser(async (tx) => exportLeadsCsv(tx, org.id, await exportLeadRows(tx, org.id, query, 10_000)));
      return { file: { contentType: 'text/csv; charset=utf-8', filename: `voxlead-leads-${new Date().toISOString().slice(0, 10)}.csv`, body } };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/leads/import`,
    summary: 'Import up to 1,000 mapped CSV rows per request',
    tag: 'CRM',
    permission: 'leads.import_export',
    requireActiveOrg: true,
    billing: WRITE,
    sensitive: true,
    body: importLeadsSchema,
    responses: { 201: 'ImportResultDTO' },
    handler: async ({ asUser, org, body }) => ({ status: 201, data: await asUser((tx) => importLeads(tx, org.id, body)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/leads/bulk`,
    summary: 'Bulk assign, change stage, tag, untag or delete (max 500)',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: bulkLeadActionSchema,
    responses: { 200: '{ affected }', 403: 'Missing leads.assign / leads.delete' },
    handler: async ({ asUser, org, body }) => {
      const need = body.action === 'assign' ? 'leads.assign' : body.action === 'delete' ? 'leads.delete' : null;
      if (need && !org.permissions.has(need)) throw new HttpError(403, 'MISSING_PERMISSION', messageFor('MISSING_PERMISSION'), { permission: need });
      const affected = await asUser(async (tx) => {
        const ids = body.leadIds;
        switch (body.action) {
          case 'delete':
            return (await tx.query<{ n: number }>(`select public.delete_leads($1, $2::uuid[]) as n`, [org.id, ids])).rows[0]!.n;
          case 'assign':
            return (await tx.query(`update public.leads set assigned_to = $3 where organization_id = $1 and id = any ($2::uuid[]) and deleted_at is null returning id`, [org.id, ids, body.assignedTo])).rows.length;
          case 'set_stage':
            return (await tx.query(`update public.leads set stage_id = $3 where organization_id = $1 and id = any ($2::uuid[]) and deleted_at is null returning id`, [org.id, ids, body.stageId])).rows.length;
          case 'add_tag':
            return (
              await tx.query(
                `insert into public.lead_tag_links (lead_id, tag_id, organization_id)
                 select l.id, $3, $1 from public.leads l where l.organization_id = $1 and l.id = any ($2::uuid[]) and l.deleted_at is null
                 on conflict do nothing returning lead_id`,
                [org.id, ids, body.tagId],
              )
            ).rows.length;
          case 'remove_tag':
            return (await tx.query(`delete from public.lead_tag_links where organization_id = $1 and lead_id = any ($2::uuid[]) and tag_id = $3 returning lead_id`, [org.id, ids, body.tagId])).rows.length;
        }
      });
      return { data: { affected: Number(affected) } };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/duplicates`,
    summary: 'Find existing contacts (and their leads) by email or phone',
    tag: 'CRM',
    permission: 'leads.read',
    query: duplicateQuerySchema,
    responses: { 200: 'DuplicateMatchDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const data = await asUser(async (tx) => {
        const phone = query.phone ? normalizePhone(query.phone, await orgCountry(tx, org.id)) : null;
        const { rows } = await tx.query<Record<string, any>>(
          `select c.*, coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'stageName', s.name))
                                   from public.leads l join public.lead_stages s on s.id = l.stage_id
                                  where l.contact_id = c.id and l.deleted_at is null), '[]'::jsonb) as leads
             from public.contacts c
            where c.organization_id = $1 and c.deleted_at is null
              and (($2::text is not null and lower(c.email) = lower($2)) or ($3::text is not null and c.phone = $3))
            limit 10`,
          [org.id, query.email ?? null, phone],
        );
        return rows.map((r): DuplicateMatchDTO => {
          const c = toContact(r);
          return { contact: { id: c.id, name: c.name, email: c.email, phone: c.phone, company: c.company }, leads: r.leads };
        });
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/leads/:leadId`,
    summary: 'Lead with contact, tags, custom values and score breakdown',
    tag: 'CRM',
    permission: 'leads.read',
    responses: { 200: 'LeadDTO', 404: 'Not found or not visible' },
    handler: async ({ asUser, org, params }) => ({ data: await asUser((tx) => leadOr404(tx, org.id, params.leadId!)) }),
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/leads/:leadId`,
    summary: 'Update a lead (stage, assignment, qualification fields, tags, custom values)',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: updateLeadSchema,
    responses: { 200: 'LeadDTO', 403: 'Reassigning needs leads.assign', 404: 'Not found' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        await updateLead(tx, org.id, params.leadId!, body);
        return leadOr404(tx, org.id, params.leadId!);
      }),
    }),
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/leads/:leadId`,
    summary: 'Delete a lead (soft delete; kept for audit)',
    tag: 'CRM',
    permission: 'leads.delete',
    requireActiveOrg: true,
    responses: { 204: 'Deleted', 404: 'Not found' },
    handler: async ({ asUser, org, params }) => {
      const n = await asUser(async (tx) => (await tx.query<{ n: number }>(`select public.delete_leads($1, $2::uuid[]) as n`, [org.id, [params.leadId]])).rows[0]!.n);
      if (!n) throw notFound('LEAD_NOT_FOUND');
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/leads/:leadId/activities`,
    summary: 'Activity history of a lead',
    tag: 'CRM',
    permission: 'leads.read',
    responses: { 200: 'ActivityDTO[]' },
    handler: async ({ asUser, org, params }) => ({
      data: await asUser(async (tx) => {
        await leadOr404(tx, org.id, params.leadId!);
        return listActivities(tx, params.leadId!);
      }),
    }),
  }),

  // ---------------------------------------------------------------- notes
  defineRoute({
    method: 'get',
    path: `${B}/leads/:leadId/notes`,
    summary: 'Notes on a lead',
    tag: 'CRM',
    permission: 'leads.read',
    responses: { 200: 'NoteDTO[]' },
    handler: async ({ asUser, org, params }) => ({
      data: await asUser(async (tx) => {
        await leadOr404(tx, org.id, params.leadId!);
        return listNotes(tx, params.leadId!);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/leads/:leadId/notes`,
    summary: 'Add a note',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: noteSchema,
    responses: { 201: 'NoteDTO' },
    handler: async ({ asUser, org, params, body }) => {
      const note = await asUser(async (tx) => {
        await leadOr404(tx, org.id, params.leadId!);
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.lead_notes (organization_id, lead_id, body, pinned) values ($1, $2, $3, $4) returning id`,
          [org.id, params.leadId, body.body, body.pinned ?? false],
        );
        return (await listNotes(tx, params.leadId!)).find((n) => n.id === rows[0]!.id);
      });
      return { status: 201, data: note };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/notes/:noteId`,
    summary: 'Edit your own note',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: updateNoteSchema,
    responses: { 204: 'Updated', 404: 'Not found or not your note' },
    handler: async ({ asUser, org, params, body }) => {
      await asUser((tx) => patchRow(tx, 'lead_notes', org.id, params.noteId!, body, { body: 'body', pinned: 'pinned' }));
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/notes/:noteId`,
    summary: 'Delete a note (author, or leads.delete)',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    responses: { 204: 'Deleted', 404: 'Not found' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) => tx.query(`delete from public.lead_notes where organization_id = $1 and id = $2 returning id`, [org.id, params.noteId]));
      if (!rows[0]) throw notFound('NOTE_NOT_FOUND');
    },
  }),

  // ---------------------------------------------------------------- tasks
  defineRoute({
    method: 'get',
    path: `${B}/tasks`,
    summary: 'Tasks and follow-ups',
    tag: 'CRM',
    permission: 'leads.read',
    query: taskListQuerySchema,
    responses: { 200: 'TaskDTO[]' },
    handler: async ({ asUser, org, query }) => {
      const params: unknown[] = [org.id];
      const conds = ['t.organization_id = $1'];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        conds.push(sql.replace('?', `$${params.length}`));
      };
      if (query.leadId) add('t.lead_id = ?', query.leadId);
      if (query.assignedTo === 'me') conds.push('t.assigned_to = auth.uid()');
      else if (query.assignedTo !== 'any') add('t.assigned_to = ?', query.assignedTo);
      if (query.status !== 'all') add('t.status = ?', query.status);
      if (query.due === 'overdue') conds.push('t.due_at < now()');
      if (query.due === 'today') conds.push(`t.due_at >= date_trunc('day', now()) and t.due_at < date_trunc('day', now()) + interval '1 day'`);
      if (query.due === 'upcoming') conds.push('t.due_at >= now()');
      conds.push('(t.lead_id is null or l.deleted_at is null)');
      const { rows } = await asUser((tx) => tx.query(`${TASK_SELECT} where ${conds.join(' and ')} order by t.due_at asc nulls last, t.created_at desc limit ${query.limit}`, params));
      return { data: rows.map(toTask) };
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/tasks`,
    summary: 'Create a task or follow-up (assigned to you by default)',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: createTaskSchema,
    responses: { 201: 'TaskDTO' },
    handler: async ({ asUser, org, body }) => {
      const task = await asUser(async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `insert into public.tasks (organization_id, lead_id, title, description, task_type, priority, due_at, assigned_to)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          [org.id, body.leadId ?? null, body.title, body.description ?? null, body.taskType, body.priority, body.dueAt ?? null, body.assignedTo ?? null],
        );
        return (await tx.query(`${TASK_SELECT} where t.id = $1`, [rows[0]!.id])).rows[0];
      });
      return { status: 201, data: toTask(task!) };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/tasks/:taskId`,
    summary: 'Update or complete a task',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: updateTaskSchema,
    responses: { 200: 'TaskDTO', 404: 'Not found' },
    handler: async ({ asUser, org, params, body }) => {
      const task = await asUser(async (tx) => {
        await patchRow(tx, 'tasks', org.id, params.taskId!, body, {
          title: 'title',
          description: 'description',
          taskType: 'task_type',
          priority: 'priority',
          status: 'status',
          dueAt: 'due_at',
          assignedTo: 'assigned_to',
        });
        return (await tx.query(`${TASK_SELECT} where t.id = $1`, [params.taskId])).rows[0];
      });
      return { data: toTask(task!) };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/tasks/:taskId`,
    summary: 'Delete a task (creator, or leads.delete)',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    responses: { 204: 'Deleted', 404: 'Not found' },
    handler: async ({ asUser, org, params }) => {
      const { rows } = await asUser((tx) => tx.query(`delete from public.tasks where organization_id = $1 and id = $2 returning id`, [org.id, params.taskId]));
      if (!rows[0]) throw notFound('TASK_NOT_FOUND');
    },
  }),

  // ---------------------------------------------------------------- contacts
  defineRoute({
    method: 'get',
    path: `${B}/contacts`,
    summary: 'Search contacts',
    tag: 'CRM',
    permission: 'leads.read',
    query: contactListQuerySchema,
    responses: { 200: '{ items: ContactDTO[] (with leadCount), total }' },
    handler: async ({ asUser, org, query }) => {
      const data = await asUser(async (tx) => {
        const params: unknown[] = [org.id];
        let where = 'c.organization_id = $1 and c.deleted_at is null';
        if (query.q) {
          params.push(`%${query.q.toLowerCase().replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
          where += ` and lower(concat_ws(' ', c.first_name, c.last_name, c.email, c.phone, c.company)) like $2`;
        }
        const total = await tx.query<{ n: string }>(`select count(*) n from public.contacts c where ${where}`, params);
        const { rows } = await tx.query<Record<string, any>>(
          `select c.*, (select count(*) from public.leads l where l.contact_id = c.id and l.deleted_at is null)::int as lead_count
             from public.contacts c where ${where}
            order by c.created_at desc, c.id limit ${query.pageSize} offset ${(query.page - 1) * query.pageSize}`,
          params,
        );
        return {
          items: rows.map((r) => ({ ...toContact(r), leadCount: r.lead_count as number })),
          total: Number(total.rows[0]?.n ?? 0),
          page: query.page,
          pageSize: query.pageSize,
        };
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'get',
    path: `${B}/contacts/:contactId`,
    summary: 'Contact with its leads',
    tag: 'CRM',
    permission: 'leads.read',
    responses: { 200: '{ contact, leads }', 404: 'Not found' },
    handler: async ({ asUser, org, params }) => {
      const data = await asUser(async (tx) => {
        const { rows } = await tx.query(`select * from public.contacts where organization_id = $1 and id = $2 and deleted_at is null`, [org.id, params.contactId]);
        if (!rows[0]) throw notFound('CONTACT_NOT_FOUND');
        const leads = (await listLeads(tx, org.id, { ...leadListQuerySchema.parse({}), pageSize: 100, contactId: params.contactId })).items;
        return { contact: toContact(rows[0]) as ContactDTO, leads };
      });
      return { data };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/contacts/:contactId`,
    summary: 'Update a contact',
    tag: 'CRM',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: contactInputSchema.partial().refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' }),
    responses: { 200: 'ContactDTO', 409: 'Duplicate email/phone' },
    handler: async ({ asUser, org, params, body }) => {
      const contact = await asUser(async (tx) => {
        await updateContact(tx, org.id, params.contactId!, body);
        return toContact((await tx.query(`select * from public.contacts where id = $1`, [params.contactId])).rows[0]!);
      });
      return { data: contact };
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/contacts/:contactId`,
    summary: 'Delete a contact and its leads (soft delete)',
    tag: 'CRM',
    permission: 'leads.delete',
    requireActiveOrg: true,
    responses: { 204: 'Deleted', 404: 'Not found' },
    handler: async ({ asUser, org, params }) => {
      await asUser((tx) => tx.query(`select public.delete_contact($1, $2)`, [org.id, params.contactId]));
    },
  }),

  // ---------------------------------------------------------------- pipeline + config
  defineRoute({
    method: 'get',
    path: `${B}/pipeline`,
    summary: 'Kanban: stages with counts and up to 50 top-scored leads each',
    tag: 'CRM',
    permission: 'leads.read',
    query: z.object({ assignedTo: z.union([z.literal('me'), z.uuid()]).optional() }),
    responses: { 200: 'PipelineDTO' },
    handler: async ({ asUser, org, query }) => ({ data: await asUser((tx) => getPipeline(tx, org.id, query.assignedTo)) }),
  }),
  defineRoute({
    method: 'get',
    path: `${B}/config`,
    summary: 'Stages, sources, tags, custom fields and scoring rules',
    tag: 'CRM settings',
    permission: 'leads.read',
    responses: { 200: 'CrmConfigDTO' },
    handler: async ({ asUser, org }) => ({ data: await asUser((tx) => getConfig(tx, org.id)) }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/stages`,
    summary: 'Add a pipeline stage (custom_pipelines feature)',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: { feature: 'custom_pipelines' },
    body: createStageSchema,
    responses: { 201: 'CrmConfigDTO' },
    handler: async ({ asUser, org, body }) => ({
      status: 201,
      data: await asUser(async (tx) => {
        await tx.query(
          `insert into public.lead_stages (organization_id, key, name, color, kind, position)
           values ($1, $2, $3, $4, $5, (select coalesce(max(position), 0) + 10 from public.lead_stages where organization_id = $1))`,
          [org.id, body.key, body.name, body.color, body.kind],
        );
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/stages/:stageId`,
    summary: 'Rename, recolor, change kind, make default or archive a stage',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: { feature: 'custom_pipelines' },
    body: updateStageSchema,
    responses: { 200: 'CrmConfigDTO', 409: 'Stage in use / default stage' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        if (body.isDefault) await tx.query(`update public.lead_stages set is_default = false where organization_id = $1 and id <> $2 and is_default`, [org.id, params.stageId]);
        await patchRow(tx, 'lead_stages', org.id, params.stageId!, body, { name: 'name', color: 'color', kind: 'kind', isDefault: 'is_default' });
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/stages/reorder`,
    summary: 'Reorder pipeline stages',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: { feature: 'custom_pipelines' },
    body: reorderSchema,
    responses: { 200: 'CrmConfigDTO' },
    handler: async ({ asUser, org, body }) => ({
      data: await asUser(async (tx) => {
        await tx.query(
          `update public.lead_stages s set position = o.ord * 10
             from unnest($2::uuid[]) with ordinality as o(id, ord)
            where s.id = o.id and s.organization_id = $1`,
          [org.id, body.ids],
        );
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/sources`,
    summary: 'Add a lead source',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: WRITE,
    body: createSourceSchema,
    responses: { 201: 'CrmConfigDTO' },
    handler: async ({ asUser, org, body }) => ({
      status: 201,
      data: await asUser(async (tx) => {
        await tx.query(`insert into public.lead_sources (organization_id, key, name) values ($1, $2, $3)`, [org.id, body.key, body.name]);
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/sources/:sourceId`,
    summary: 'Rename or archive a source',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: WRITE,
    body: updateSourceSchema,
    responses: { 200: 'CrmConfigDTO' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        await patchRow(tx, 'lead_sources', org.id, params.sourceId!, body, { name: 'name' });
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'post',
    path: `${B}/tags`,
    summary: 'Create a tag',
    tag: 'CRM settings',
    permission: 'leads.write',
    requireActiveOrg: true,
    billing: WRITE,
    body: tagSchema,
    responses: { 201: 'TagDTO', 409: 'Exists' },
    handler: async ({ asUser, org, body }) => {
      const { rows } = await asUser((tx) =>
        tx.query<{ id: string; name: string; color: string }>(`insert into public.lead_tags (organization_id, name, color) values ($1, $2, $3) returning id, name, color`, [org.id, body.name, body.color]),
      );
      return { status: 201, data: rows[0] };
    },
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/tags/:tagId`,
    summary: 'Rename or recolor a tag',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: WRITE,
    body: updateTagSchema,
    responses: { 204: 'Updated' },
    handler: async ({ asUser, org, params, body }) => {
      await asUser((tx) => patchRow(tx, 'lead_tags', org.id, params.tagId!, body, { name: 'name', color: 'color' }));
    },
  }),
  defineRoute({
    method: 'delete',
    path: `${B}/tags/:tagId`,
    summary: 'Delete a tag (removes it from all leads)',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    responses: { 204: 'Deleted' },
    handler: async ({ asUser, org, params }) => {
      await asUser(async (tx) => {
        await tx.query(`delete from public.lead_tags where organization_id = $1 and id = $2`, [org.id, params.tagId]);
        await tx.query(`select public.rescore_organization_leads($1)`, [org.id]);
      });
    },
  }),
  defineRoute({
    method: 'post',
    path: `${B}/custom-fields`,
    summary: 'Add a custom lead field (custom_fields feature)',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: { feature: 'custom_fields' },
    body: createCustomFieldSchema,
    responses: { 201: 'CrmConfigDTO' },
    handler: async ({ asUser, org, body }) => ({
      status: 201,
      data: await asUser(async (tx) => {
        await tx.query(
          `insert into public.lead_custom_fields (organization_id, key, label, field_type, options, required, position)
           values ($1, $2, $3, $4, $5::jsonb, $6, (select coalesce(max(position), 0) + 10 from public.lead_custom_fields where organization_id = $1))`,
          [org.id, body.key, body.label, body.fieldType, JSON.stringify(body.options), body.required],
        );
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'patch',
    path: `${B}/custom-fields/:fieldId`,
    summary: 'Edit or archive a custom field (type and key are fixed)',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: { feature: 'custom_fields' },
    body: updateCustomFieldSchema,
    responses: { 200: 'CrmConfigDTO' },
    handler: async ({ asUser, org, params, body }) => ({
      data: await asUser(async (tx) => {
        const fields = { ...body, options: body.options ? JSON.stringify(body.options) : undefined };
        await patchRow(tx, 'lead_custom_fields', org.id, params.fieldId!, fields, { label: 'label', options: 'options', required: 'required' });
        return getConfig(tx, org.id);
      }),
    }),
  }),
  defineRoute({
    method: 'put',
    path: `${B}/scoring-rules`,
    summary: 'Replace the lead scoring rules and rescore every lead (crm_advanced feature)',
    tag: 'CRM settings',
    permission: 'crm.configure',
    requireActiveOrg: true,
    billing: { feature: 'crm_advanced' },
    body: replaceScoringRulesSchema,
    responses: { 200: 'CrmConfigDTO' },
    handler: async ({ asUser, org, body }) => ({
      data: await asUser(async (tx) => {
        await tx.query(`delete from public.lead_scoring_rules where organization_id = $1`, [org.id]);
        for (const [i, r] of body.rules.entries()) {
          await tx.query(
            `insert into public.lead_scoring_rules (organization_id, name, criterion, params, points, active, position) values ($1, $2, $3, $4::jsonb, $5, $6, $7)`,
            [org.id, r.name, r.criterion, JSON.stringify(r.params), r.points, r.active, (i + 1) * 10],
          );
        }
        await tx.query(`select public.rescore_organization_leads($1)`, [org.id]);
        return getConfig(tx, org.id);
      }),
    }),
  }),
];
