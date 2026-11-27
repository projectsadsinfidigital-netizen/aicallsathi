/**
 * CRM read queries. All run under the caller's RLS context, so visibility
 * (e.g. sales agents only seeing their assigned leads) is enforced by Postgres.
 */
import type { Queryable } from '@voxlead/database';
import {
  contactDisplayName,
  type ActivityDTO,
  type ContactDTO,
  type CrmConfigDTO,
  type LeadDTO,
  type LeadListItemDTO,
  type LeadPageDTO,
  type NoteDTO,
  type PersonRef,
  type TaskDTO,
} from '@voxlead/shared-types';
import type { LeadListQuery } from '@voxlead/validation';

type Row = Record<string, any>;
const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());
const isoReq = (v: unknown): string => new Date(v as string).toISOString();
const person = (id: unknown, name: unknown, email: unknown): PersonRef | null =>
  id ? { id: String(id), name: (name as string | null) ?? null, email: String(email ?? '') } : null;

export function toContact(r: Row, prefix = ''): ContactDTO {
  const g = (k: string) => r[`${prefix}${k}`];
  const c = {
    id: g('id'),
    firstName: g('first_name') ?? null,
    lastName: g('last_name') ?? null,
    email: g('email') ?? null,
    phone: g('phone') ?? null,
    company: g('company') ?? null,
    jobTitle: g('job_title') ?? null,
    city: g('city') ?? null,
    region: g('region') ?? null,
    countryCode: g('country_code') ?? null,
    doNotContact: !!g('do_not_contact'),
    doNotContactReason: g('do_not_contact_reason') ?? null,
    createdAt: isoReq(g('created_at')),
    updatedAt: isoReq(g('updated_at')),
  };
  return { ...c, name: contactDisplayName(c) };
}

const LEAD_SELECT = `
  select l.*,
         c.id as c_id, c.first_name as c_first_name, c.last_name as c_last_name, c.email as c_email, c.phone as c_phone,
         c.company as c_company, c.job_title as c_job_title, c.city as c_city, c.region as c_region,
         c.country_code as c_country_code, c.do_not_contact as c_do_not_contact,
         c.do_not_contact_reason as c_do_not_contact_reason, c.created_at as c_created_at, c.updated_at as c_updated_at,
         s.key as stage_key, s.name as stage_name, s.color as stage_color, s.kind as stage_kind,
         src.key as source_key, src.name as source_name,
         ap.full_name as assignee_name, ap.email as assignee_email,
         coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) order by lower(t.name))
                     from public.lead_tag_links tl join public.lead_tags t on t.id = tl.tag_id
                    where tl.lead_id = l.id), '[]'::jsonb) as tags
    from public.leads l
    join public.contacts c on c.id = l.contact_id
    join public.lead_stages s on s.id = l.stage_id
    left join public.lead_sources src on src.id = l.source_id
    left join public.profiles ap on ap.id = l.assigned_to`;

function toListItem(r: Row): LeadListItemDTO {
  const contact = toContact(r, 'c_');
  return {
    id: r.id,
    title: r.title,
    contact: { id: contact.id, name: contact.name, email: contact.email, phone: contact.phone, company: contact.company, doNotContact: contact.doNotContact },
    stage: { id: r.stage_id, key: r.stage_key, name: r.stage_name, color: r.stage_color, kind: r.stage_kind },
    source: r.source_id ? { id: r.source_id, key: r.source_key, name: r.source_name } : null,
    assignee: person(r.assigned_to, r.assignee_name, r.assignee_email),
    score: Number(r.score),
    tags: r.tags ?? [],
    nextFollowUpAt: iso(r.next_follow_up_at),
    createdAt: isoReq(r.created_at),
    updatedAt: isoReq(r.updated_at),
  };
}

const SORTS: Record<LeadListQuery['sort'], string> = {
  created_desc: 'l.created_at desc, l.id',
  created_asc: 'l.created_at asc, l.id',
  updated_desc: 'l.updated_at desc, l.id',
  score_desc: 'l.score desc, l.created_at desc, l.id',
  follow_up_asc: 'l.next_follow_up_at asc nulls last, l.id',
  name_asc: "lower(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '') || coalesce(c.email, '')) asc, l.id",
};

/** Builds the WHERE clause shared by the list, pipeline and export. */
export function leadFilters(orgId: string, q: Partial<LeadListQuery> & { contactId?: string }): { where: string; params: unknown[] } {
  const params: unknown[] = [orgId];
  const conds = ['l.organization_id = $1', 'l.deleted_at is null'];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    conds.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (q.q) add(`l.search_text like '%' || ? || '%'`, q.q.toLowerCase().replace(/[%_\\]/g, (m) => `\\${m}`));
  if (q.stageIds?.length) add('l.stage_id = any (?::uuid[])', q.stageIds);
  if (q.sourceId) add('l.source_id = ?', q.sourceId);
  if (q.contactId) add('l.contact_id = ?', q.contactId);
  if (q.assignedTo === 'me') conds.push('l.assigned_to = auth.uid()');
  else if (q.assignedTo === 'unassigned') conds.push('l.assigned_to is null');
  else if (q.assignedTo) add('l.assigned_to = ?', q.assignedTo);
  if (q.tagId) add('exists (select 1 from public.lead_tag_links x where x.lead_id = l.id and x.tag_id = ?)', q.tagId);
  if (q.minScore !== undefined) add('l.score >= ?', q.minScore);
  if (q.maxScore !== undefined) add('l.score <= ?', q.maxScore);
  if (q.createdFrom) add('l.created_at >= ?::date', q.createdFrom);
  if (q.createdTo) add(`l.created_at < (?::date + interval '1 day')`, q.createdTo);
  if (q.followUpDue === 'overdue') conds.push('l.next_follow_up_at < now()');
  if (q.followUpDue === 'today') conds.push(`l.next_follow_up_at >= date_trunc('day', now()) and l.next_follow_up_at < date_trunc('day', now()) + interval '1 day'`);
  if (q.followUpDue === 'upcoming') conds.push('l.next_follow_up_at >= now()');
  return { where: conds.join(' and '), params };
}

export async function listLeads(tx: Queryable, orgId: string, q: LeadListQuery & { contactId?: string }): Promise<LeadPageDTO> {
  const { where, params } = leadFilters(orgId, q);
  const total = await tx.query<{ n: string }>(
    `select count(*) as n from public.leads l join public.contacts c on c.id = l.contact_id where ${where}`,
    params,
  );
  const rows = await tx.query<Row>(
    `${LEAD_SELECT} where ${where} order by ${SORTS[q.sort]} limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`,
    params,
  );
  return { items: rows.rows.map(toListItem), total: Number(total.rows[0]?.n ?? 0), page: q.page, pageSize: q.pageSize };
}

export async function exportLeadRows(tx: Queryable, orgId: string, q: Partial<LeadListQuery>, limit: number) {
  const { where, params } = leadFilters(orgId, q);
  const { rows } = await tx.query<Row>(`${LEAD_SELECT} where ${where} order by l.created_at desc, l.id limit ${limit}`, params);
  return rows;
}

export async function getLead(tx: Queryable, orgId: string, leadId: string): Promise<LeadDTO | null> {
  const { rows } = await tx.query<Row>(`${LEAD_SELECT} where l.organization_id = $1 and l.id = $2 and l.deleted_at is null`, [orgId, leadId]);
  const r = rows[0];
  if (!r) return null;
  const values = await tx.query<{ key: string; value: unknown }>(
    `select f.key, v.value from public.lead_custom_values v join public.lead_custom_fields f on f.id = v.field_id where v.lead_id = $1`,
    [leadId],
  );
  return {
    ...toListItem(r),
    contact: toContact(r, 'c_'),
    scoreBreakdown: r.score_breakdown ?? [],
    requirements: r.requirements,
    budgetAmount: r.budget_amount == null ? null : Number(r.budget_amount),
    budgetCurrency: r.budget_currency,
    location: r.location,
    purchaseTimeline: r.purchase_timeline,
    appointmentInterest: r.appointment_interest,
    lastCallOutcome: r.last_call_outcome,
    engagementCount: Number(r.engagement_count),
    utm: { source: r.utm_source, medium: r.utm_medium, campaign: r.utm_campaign, term: r.utm_term, content: r.utm_content },
    referrerUrl: r.referrer_url,
    landingPageUrl: r.landing_page_url,
    convertedAt: iso(r.converted_at),
    lostReason: r.lost_reason,
    customValues: Object.fromEntries(values.rows.map((v) => [v.key, v.value])),
    createdBy: r.created_by,
  };
}

export async function getPipeline(tx: Queryable, orgId: string, assignedTo?: 'me' | string, perStage = 50) {
  const stages = (await getConfig(tx, orgId)).stages.filter((s) => !s.archived);
  const { where, params } = leadFilters(orgId, { assignedTo });
  const counts = await tx.query<{ stage_id: string; n: string }>(
    `select l.stage_id, count(*) as n from public.leads l join public.contacts c on c.id = l.contact_id where ${where} group by l.stage_id`,
    params,
  );
  const rows = await tx.query<Row>(
    `select * from (
       select x.*, row_number() over (partition by x.stage_id order by x.score desc, x.created_at desc) as rn
         from (${LEAD_SELECT} where ${where}) x
     ) ranked where rn <= ${perStage}`,
    params,
  );
  return {
    stages: stages.map((s) => ({
      ...s,
      count: Number(counts.rows.find((c) => c.stage_id === s.id)?.n ?? 0),
      leads: rows.rows.filter((r) => r.stage_id === s.id).map(toListItem),
    })),
  };
}

export async function getConfig(tx: Queryable, orgId: string): Promise<CrmConfigDTO> {
  const stages = await tx.query<Row>(`select * from public.lead_stages where organization_id = $1 order by position, created_at`, [orgId]);
  const sources = await tx.query<Row>(`select * from public.lead_sources where organization_id = $1 order by name`, [orgId]);
  const tags = await tx.query<Row>(`select * from public.lead_tags where organization_id = $1 order by lower(name)`, [orgId]);
  const fields = await tx.query<Row>(`select * from public.lead_custom_fields where organization_id = $1 order by position, created_at`, [orgId]);
  const rules = await tx.query<Row>(`select * from public.lead_scoring_rules where organization_id = $1 order by position, created_at`, [orgId]);
  return {
    stages: stages.rows.map((s) => ({ id: s.id, key: s.key, name: s.name, color: s.color, kind: s.kind, position: s.position, isDefault: s.is_default, archived: !!s.archived_at })),
    sources: sources.rows.map((s) => ({ id: s.id, key: s.key, name: s.name, archived: !!s.archived_at })),
    tags: tags.rows.map((t) => ({ id: t.id, name: t.name, color: t.color })),
    customFields: fields.rows.map((f) => ({
      id: f.id,
      key: f.key,
      label: f.label,
      fieldType: f.field_type,
      options: f.options ?? [],
      required: f.required,
      position: f.position,
      archived: !!f.archived_at,
    })),
    scoringRules: rules.rows.map((r) => ({ id: r.id, name: r.name, criterion: r.criterion, params: r.params ?? {}, points: r.points, active: r.active, position: r.position })),
  };
}

export async function listNotes(tx: Queryable, leadId: string): Promise<NoteDTO[]> {
  const { rows } = await tx.query<Row>(
    `select n.*, p.full_name, p.email from public.lead_notes n left join public.profiles p on p.id = n.author_id
      where n.lead_id = $1 order by n.pinned desc, n.created_at desc`,
    [leadId],
  );
  return rows.map((n) => ({
    id: n.id,
    leadId: n.lead_id,
    body: n.body,
    pinned: n.pinned,
    author: person(n.author_id, n.full_name, n.email),
    createdAt: isoReq(n.created_at),
    updatedAt: isoReq(n.updated_at),
  }));
}

export const TASK_SELECT = `
  select t.*, l.title as lead_title, p.full_name as assignee_name, p.email as assignee_email
    from public.tasks t
    left join public.leads l on l.id = t.lead_id
    left join public.profiles p on p.id = t.assigned_to`;

export function toTask(t: Row): TaskDTO {
  return {
    id: t.id,
    leadId: t.lead_id,
    leadTitle: t.lead_title ?? null,
    title: t.title,
    description: t.description,
    taskType: t.task_type,
    priority: t.priority,
    status: t.status,
    dueAt: iso(t.due_at),
    assignee: person(t.assigned_to, t.assignee_name, t.assignee_email),
    completedAt: iso(t.completed_at),
    createdAt: isoReq(t.created_at),
  };
}

export async function listActivities(tx: Queryable, leadId: string, limit = 100): Promise<ActivityDTO[]> {
  const { rows } = await tx.query<Row>(
    `select a.*, p.full_name, p.email from public.activities a left join public.profiles p on p.id = a.actor_user_id
      where a.lead_id = $1 order by a.created_at desc, a.id limit $2`,
    [leadId, limit],
  );
  return rows.map((a) => ({
    id: a.id,
    activityType: a.activity_type,
    actor: person(a.actor_user_id, a.full_name, a.email),
    metadata: a.metadata ?? {},
    createdAt: isoReq(a.created_at),
  }));
}
