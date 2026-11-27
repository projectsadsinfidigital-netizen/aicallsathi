/**
 * CRM write logic. Everything runs inside the caller's RLS transaction, so the
 * database enforces visibility, permissions and plan features; this module adds
 * normalization, duplicate detection, custom-field validation, import and export.
 */
import { randomUUID } from 'node:crypto';
import { mapDatabaseError, type Queryable } from '@voxlead/database';
import { LEAD_CSV_COLUMNS, type ImportResultDTO } from '@voxlead/shared-types';
import { contactInputSchema, normalizePhone, type CreateLeadInput, type UpdateLeadInput } from '@voxlead/validation';
import type { z } from 'zod';
import { HttpError, messageFor } from '../http/errors.js';

type ContactIn = z.output<typeof contactInputSchema>;
type LeadCreate = Omit<CreateLeadInput, 'contact'> & { contact: ContactIn; allowDuplicate?: boolean };
type LeadPatch = UpdateLeadInput;

const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);

/** Runs `fn` in a savepoint so a failing statement does not abort the whole transaction. */
export async function withSavepoint<T>(tx: Queryable, fn: () => Promise<T>): Promise<T> {
  const name = `sp_${randomUUID().replace(/-/g, '')}`;
  await tx.query(`savepoint ${name}`);
  try {
    const result = await fn();
    await tx.query(`release savepoint ${name}`);
    return result;
  } catch (error) {
    await tx.query(`rollback to savepoint ${name}`);
    throw error;
  }
}

export async function orgCountry(tx: Queryable, orgId: string): Promise<string | null> {
  const { rows } = await tx.query<{ country_code: string | null }>(`select country_code from public.organizations where id = $1`, [orgId]);
  return rows[0]?.country_code ?? null;
}

const CONTACT_COLUMNS = {
  firstName: 'first_name',
  lastName: 'last_name',
  email: 'email',
  phone: 'phone',
  company: 'company',
  jobTitle: 'job_title',
  city: 'city',
  region: 'region',
  countryCode: 'country_code',
  doNotContact: 'do_not_contact',
  doNotContactReason: 'do_not_contact_reason',
} as const;

const LEAD_COLUMNS = {
  title: 'title',
  stageId: 'stage_id',
  sourceId: 'source_id',
  assignedTo: 'assigned_to',
  requirements: 'requirements',
  budgetAmount: 'budget_amount',
  budgetCurrency: 'budget_currency',
  location: 'location',
  purchaseTimeline: 'purchase_timeline',
  appointmentInterest: 'appointment_interest',
  lastCallOutcome: 'last_call_outcome',
  utmSource: 'utm_source',
  utmMedium: 'utm_medium',
  utmCampaign: 'utm_campaign',
  utmTerm: 'utm_term',
  utmContent: 'utm_content',
  referrerUrl: 'referrer_url',
  landingPageUrl: 'landing_page_url',
  lostReason: 'lost_reason',
} as const;

/** Normalizes the phone (E.164) using the organization's country. */
export function normalizeContact<T extends Partial<ContactIn>>(c: T, country: string | null): T {
  if (c.phone === undefined || c.phone === null) return c;
  const phone = normalizePhone(c.phone, c.countryCode ?? country);
  if (!phone) throw fail(422, 'INVALID_PHONE');
  return { ...c, phone };
}

function setClause(input: Record<string, unknown>, columns: Record<string, string>, startAt: number) {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of Object.entries(columns)) {
    if (input[key] !== undefined) {
      values.push(input[key]);
      sets.push(`${column} = $${startAt + values.length}`);
    }
  }
  return { sets, values };
}

async function findContact(tx: Queryable, orgId: string, email: string | null | undefined, phone: string | null | undefined) {
  if (!email && !phone) return null;
  const { rows } = await tx.query<{ id: string }>(
    `select id from public.contacts
      where organization_id = $1 and deleted_at is null
        and (($2::text is not null and lower(email) = lower($2)) or ($3::text is not null and phone = $3))
      order by created_at limit 1`,
    [orgId, email ?? null, phone ?? null],
  );
  return rows[0]?.id ?? null;
}

async function openLeadFor(tx: Queryable, contactId: string) {
  const { rows } = await tx.query<{ id: string }>(
    `select l.id from public.leads l join public.lead_stages s on s.id = l.stage_id
      where l.contact_id = $1 and l.deleted_at is null and s.kind = 'open' order by l.created_at desc limit 1`,
    [contactId],
  );
  return rows[0]?.id ?? null;
}

async function insertContact(tx: Queryable, orgId: string, c: Partial<ContactIn>): Promise<string> {
  const cols = Object.entries(CONTACT_COLUMNS).filter(([k]) => c[k as keyof ContactIn] !== undefined);
  try {
    const { rows } = await withSavepoint(tx, () =>
      tx.query<{ id: string }>(
        `insert into public.contacts (organization_id, ${cols.map(([, col]) => col).join(', ')})
         values ($1${cols.map((_, i) => `, $${i + 2}`).join('')}) returning id`,
        [orgId, ...cols.map(([k]) => c[k as keyof ContactIn])],
      ),
    );
    return rows[0]!.id;
  } catch (error) {
    // Exists but is not visible to this user (e.g. a sales agent): report without details.
    if (mapDatabaseError(error)?.code === 'DUPLICATE_CONTACT') throw fail(409, 'DUPLICATE_CONTACT');
    throw error;
  }
}

/** Fills in contact fields that are currently empty (never overwrites). */
async function fillContact(tx: Queryable, contactId: string, c: Partial<ContactIn>) {
  const sets: string[] = [];
  const values: unknown[] = [contactId];
  for (const [key, column] of Object.entries(CONTACT_COLUMNS)) {
    const v = c[key as keyof ContactIn];
    if (v !== undefined && v !== null && key !== 'doNotContact') {
      values.push(v);
      sets.push(`${column} = coalesce(${column}, $${values.length})`);
    }
  }
  if (!sets.length) return;
  try {
    await withSavepoint(tx, () => tx.query(`update public.contacts set ${sets.join(', ')} where id = $1`, values));
  } catch (error) {
    if (mapDatabaseError(error)?.code !== 'DUPLICATE_CONTACT') throw error;
  }
}

async function defaultStage(tx: Queryable, orgId: string) {
  const { rows } = await tx.query<{ id: string }>(
    `select id from public.lead_stages where organization_id = $1 and archived_at is null order by is_default desc, position limit 1`,
    [orgId],
  );
  return rows[0]!.id;
}

async function sourceByKey(tx: Queryable, orgId: string, key: string) {
  const { rows } = await tx.query<{ id: string }>(`select id from public.lead_sources where organization_id = $1 and key = $2`, [orgId, key]);
  return rows[0]?.id ?? null;
}

async function insertLead(tx: Queryable, orgId: string, contactId: string, input: Partial<LeadPatch>, importId?: string): Promise<string> {
  const data: Record<string, unknown> = { ...input };
  data.stageId ??= await defaultStage(tx, orgId);
  if (data.sourceId === undefined) data.sourceId = await sourceByKey(tx, orgId, importId ? 'import' : 'manual');
  const cols = Object.entries(LEAD_COLUMNS).filter(([k]) => data[k] !== undefined);
  const { rows } = await tx.query<{ id: string }>(
    `insert into public.leads (organization_id, contact_id, import_id${cols.map(([, c]) => `, ${c}`).join('')})
     values ($1, $2, $3${cols.map((_, i) => `, $${i + 4}`).join('')}) returning id`,
    [orgId, contactId, importId ?? null, ...cols.map(([k]) => data[k])],
  );
  return rows[0]!.id;
}

// ---------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------
interface FieldDef {
  id: string;
  key: string;
  field_type: string;
  options: string[];
  required: boolean;
}

async function customFields(tx: Queryable, orgId: string): Promise<FieldDef[]> {
  const { rows } = await tx.query<FieldDef>(
    `select id, key, field_type, options, required from public.lead_custom_fields where organization_id = $1 and archived_at is null`,
    [orgId],
  );
  return rows;
}

/** Validates and coerces a value for a custom field. Strings from CSV are coerced. */
export function coerceCustomValue(field: FieldDef, raw: unknown, country: string | null): unknown {
  const bad = () => fail(422, 'INVALID_CUSTOM_VALUE', { field: field.key });
  const str = typeof raw === 'string' ? raw.trim() : raw;
  switch (field.field_type) {
    case 'number': {
      const n = typeof str === 'number' ? str : Number(str);
      if (!Number.isFinite(n)) throw bad();
      return n;
    }
    case 'boolean':
      if (typeof str === 'boolean') return str;
      if (typeof str === 'string' && /^(true|yes|1)$/i.test(str)) return true;
      if (typeof str === 'string' && /^(false|no|0)$/i.test(str)) return false;
      throw bad();
    case 'date':
      if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str) || Number.isNaN(Date.parse(str))) throw bad();
      return str;
    case 'email':
      if (typeof str !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(str)) throw bad();
      return str.toLowerCase();
    case 'url':
      if (typeof str !== 'string' || !/^https?:\/\/\S+$/i.test(str)) throw bad();
      return str;
    case 'phone': {
      const p = typeof str === 'string' ? normalizePhone(str, country) : null;
      if (!p) throw bad();
      return p;
    }
    case 'select':
      if (typeof str !== 'string' || !field.options.includes(str)) throw bad();
      return str;
    case 'multiselect': {
      const list = Array.isArray(str) ? str : typeof str === 'string' ? str.split(/[;,]/).map((s) => s.trim()).filter(Boolean) : null;
      if (!list || list.some((v) => typeof v !== 'string' || !field.options.includes(v))) throw bad();
      return list;
    }
    default:
      if (typeof str !== 'string' || str.length > 2000) throw bad();
      return str;
  }
}

async function writeCustomValues(
  tx: Queryable,
  orgId: string,
  leadId: string,
  values: Record<string, unknown> | undefined,
  opts: { creating: boolean; country: string | null; fields?: FieldDef[] },
) {
  const fields = opts.fields ?? (await customFields(tx, orgId));
  const provided = values ?? {};
  if (opts.creating) {
    const missing = fields.find((f) => f.required && (provided[f.key] === undefined || provided[f.key] === null || provided[f.key] === ''));
    if (missing) throw fail(422, 'CUSTOM_FIELD_REQUIRED', { field: missing.key });
  }
  for (const [key, raw] of Object.entries(provided)) {
    const field = fields.find((f) => f.key === key);
    if (!field) throw fail(422, 'UNKNOWN_CUSTOM_FIELD', { field: key });
    if (raw === null || raw === '') {
      if (field.required) throw fail(422, 'CUSTOM_FIELD_REQUIRED', { field: key });
      await tx.query(`delete from public.lead_custom_values where lead_id = $1 and field_id = $2`, [leadId, field.id]);
      continue;
    }
    await tx.query(
      `insert into public.lead_custom_values (organization_id, lead_id, field_id, value) values ($1, $2, $3, $4::jsonb)
       on conflict (lead_id, field_id) do update set value = excluded.value`,
      [orgId, leadId, field.id, JSON.stringify(coerceCustomValue(field, raw, opts.country))],
    );
  }
}

async function setTags(tx: Queryable, orgId: string, leadId: string, tagIds: string[]) {
  await tx.query(`delete from public.lead_tag_links where lead_id = $1 and not (tag_id = any ($2::uuid[]))`, [leadId, tagIds]);
  for (const tagId of tagIds) {
    await tx.query(
      `insert into public.lead_tag_links (lead_id, tag_id, organization_id) values ($1, $2, $3) on conflict do nothing`,
      [leadId, tagId, orgId],
    );
  }
}

// ---------------------------------------------------------------------------
// Public operations
// ---------------------------------------------------------------------------
export async function createLead(tx: Queryable, orgId: string, input: LeadCreate): Promise<string> {
  const country = await orgCountry(tx, orgId);
  const contact = normalizeContact(input.contact, country);
  let contactId = await findContact(tx, orgId, contact.email, contact.phone);
  if (contactId) {
    if (!input.allowDuplicate) {
      const existing = await openLeadFor(tx, contactId);
      if (existing) throw fail(409, 'DUPLICATE_LEAD', { leadId: existing, contactId });
    }
    await fillContact(tx, contactId, contact);
  } else {
    contactId = await insertContact(tx, orgId, contact);
  }
  const { tagIds, customValues, contact: _c, allowDuplicate: _a, ...lead } = input;
  const leadId = await insertLead(tx, orgId, contactId, lead);
  if (tagIds?.length) await setTags(tx, orgId, leadId, tagIds);
  await writeCustomValues(tx, orgId, leadId, customValues, { creating: true, country });
  return leadId;
}

export async function updateLead(tx: Queryable, orgId: string, leadId: string, input: LeadPatch) {
  const { tagIds, customValues, ...fields } = input;
  const { sets, values } = setClause(fields, LEAD_COLUMNS, 2);
  const target = await tx.query<{ id: string }>(
    sets.length
      ? `update public.leads set ${sets.join(', ')} where organization_id = $1 and id = $2 and deleted_at is null returning id`
      : `select id from public.leads where organization_id = $1 and id = $2 and deleted_at is null`,
    [orgId, leadId, ...values],
  );
  if (!target.rows[0]) throw fail(404, 'LEAD_NOT_FOUND');
  if (tagIds) await setTags(tx, orgId, leadId, tagIds);
  if (customValues) await writeCustomValues(tx, orgId, leadId, customValues, { creating: false, country: await orgCountry(tx, orgId) });
}

export async function updateContact(tx: Queryable, orgId: string, contactId: string, input: Partial<ContactIn>) {
  const c = normalizeContact(input, await orgCountry(tx, orgId));
  const { sets, values } = setClause(c, CONTACT_COLUMNS, 2);
  if (!sets.length) throw fail(422, 'VALIDATION_FAILED');
  const { rows } = await tx.query(
    `update public.contacts set ${sets.join(', ')} where organization_id = $1 and id = $2 and deleted_at is null returning id`,
    [orgId, contactId, ...values],
  );
  if (!rows[0]) throw fail(404, 'CONTACT_NOT_FOUND');
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
const TIMELINE_ALIASES: Record<string, string> = {
  immediate: 'immediate', now: 'immediate', '1 month': 'within_1_month', within_1_month: 'within_1_month',
  '3 months': 'within_3_months', within_3_months: 'within_3_months', '6 months': 'within_6_months',
  within_6_months: 'within_6_months', later: 'later', unknown: 'unknown',
};

const normKey = (k: string) => k.trim().toLowerCase().replace(/[\s-]+/g, '_');

export async function importLeads(
  tx: Queryable,
  orgId: string,
  input: { fileName?: string; duplicateMode: 'skip' | 'update' | 'create_lead'; rows: Record<string, string>[] },
): Promise<ImportResultDTO> {
  const importId = randomUUID();
  const country = await orgCountry(tx, orgId);
  const fields = await customFields(tx, orgId);
  const stages = (await tx.query<{ id: string; key: string; name: string }>(`select id, key, name from public.lead_stages where organization_id = $1 and archived_at is null`, [orgId])).rows;
  const sources = (await tx.query<{ id: string; key: string; name: string }>(`select id, key, name from public.lead_sources where organization_id = $1 and archived_at is null`, [orgId])).rows;
  const tagCache = new Map<string, string>(
    (await tx.query<{ id: string; name: string }>(`select id, name from public.lead_tags where organization_id = $1`, [orgId])).rows.map((t) => [t.name.toLowerCase(), t.id]),
  );
  const byKeyOrName = <T extends { key: string; name: string }>(list: T[], v: string) =>
    list.find((x) => x.key === normKey(v) || x.name.toLowerCase() === v.trim().toLowerCase());

  const result: ImportResultDTO = { importId, totalRows: input.rows.length, created: 0, updated: 0, skipped: 0, failed: 0, errors: [] };

  for (const [index, rawRow] of input.rows.entries()) {
    const row: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawRow)) row[normKey(k)] = (v ?? '').trim();
    const v = (k: string) => (row[k] ? row[k] : undefined);
    try {
      await withSavepoint(tx, async () => {
        const contact = normalizeContact(
          contactInputSchema.parse({
            firstName: v('first_name'),
            lastName: v('last_name'),
            email: v('email'),
            phone: v('phone'),
            company: v('company'),
            jobTitle: v('job_title'),
            city: v('city'),
            region: v('region'),
            countryCode: v('country_code'),
          }),
          country,
        );
        if (!(contact.firstName || contact.lastName || contact.email || contact.phone || contact.company)) {
          throw new Error('Row has no name, email, phone or company');
        }
        const stage = v('stage') ? byKeyOrName(stages, v('stage')!) : undefined;
        if (v('stage') && !stage) throw new Error(`Unknown stage "${v('stage')}"`);
        const source = v('source') ? byKeyOrName(sources, v('source')!) : undefined;
        if (v('source') && !source) throw new Error(`Unknown source "${v('source')}"`);
        const timeline = v('purchase_timeline') ? TIMELINE_ALIASES[normKey(v('purchase_timeline')!).replace(/_/g, ' ')] ?? TIMELINE_ALIASES[normKey(v('purchase_timeline')!)] : undefined;
        if (v('purchase_timeline') && !timeline) throw new Error(`Unknown purchase timeline "${v('purchase_timeline')}"`);
        const budget = v('budget_amount') ? Number(v('budget_amount')!.replace(/[,\s]/g, '')) : undefined;
        if (budget !== undefined && !(Number.isFinite(budget) && budget >= 0)) throw new Error('Invalid budget_amount');

        const lead: Partial<LeadPatch> = {
          title: v('title'),
          stageId: stage?.id,
          ...(source ? { sourceId: source.id } : {}),
          requirements: v('requirements'),
          budgetAmount: budget,
          budgetCurrency: v('budget_currency')?.toUpperCase(),
          location: v('location'),
          purchaseTimeline: timeline as LeadPatch['purchaseTimeline'],
          utmSource: v('utm_source'),
          utmMedium: v('utm_medium'),
          utmCampaign: v('utm_campaign'),
          utmTerm: v('utm_term'),
          utmContent: v('utm_content'),
        };
        const custom: Record<string, unknown> = {};
        for (const f of fields) if (v(f.key) !== undefined) custom[f.key] = v(f.key);

        const tagIds: string[] = [];
        for (const name of (v('tags') ?? '').split(/[;,]/).map((s) => s.trim()).filter(Boolean)) {
          let id = tagCache.get(name.toLowerCase());
          if (!id) {
            const { rows } = await tx.query<{ id: string }>(`insert into public.lead_tags (organization_id, name) values ($1, $2) returning id`, [orgId, name.slice(0, 40)]);
            id = rows[0]!.id;
            tagCache.set(name.toLowerCase(), id);
          }
          tagIds.push(id);
        }

        const existing = await findContact(tx, orgId, contact.email, contact.phone);
        if (existing && input.duplicateMode === 'skip') {
          result.skipped++;
          return;
        }
        if (existing && input.duplicateMode === 'update') {
          await fillContact(tx, existing, contact);
          const latest = (await tx.query<{ id: string }>(`select id from public.leads where contact_id = $1 and deleted_at is null order by created_at desc limit 1`, [existing])).rows[0];
          if (latest) {
            const patch = Object.fromEntries(Object.entries(lead).filter(([, x]) => x !== undefined)) as LeadPatch;
            if (Object.keys(patch).length) await updateLead(tx, orgId, latest.id, patch);
            for (const tagId of tagIds) await tx.query(`insert into public.lead_tag_links (lead_id, tag_id, organization_id) values ($1, $2, $3) on conflict do nothing`, [latest.id, tagId, orgId]);
            if (Object.keys(custom).length) await writeCustomValues(tx, orgId, latest.id, custom, { creating: false, country, fields });
          } else {
            const leadId = await insertLead(tx, orgId, existing, lead, importId);
            if (tagIds.length) await setTags(tx, orgId, leadId, tagIds);
            await writeCustomValues(tx, orgId, leadId, custom, { creating: true, country, fields });
          }
          result.updated++;
          return;
        }
        const contactId = existing ?? (await insertContact(tx, orgId, contact));
        const leadId = await insertLead(tx, orgId, contactId, lead, importId);
        if (tagIds.length) await setTags(tx, orgId, leadId, tagIds);
        await writeCustomValues(tx, orgId, leadId, custom, { creating: true, country, fields });
        result.created++;
      });
    } catch (error) {
      result.failed++;
      const message =
        error instanceof HttpError
          ? error.message
          : (error as { issues?: Array<{ path: unknown[]; message: string }> }).issues?.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') ??
            (mapDatabaseError(error) ? messageFor(mapDatabaseError(error)!.code) : (error as Error).message);
      if (result.errors.length < 200) result.errors.push({ row: index + 2, message: message.slice(0, 300) });
    }
  }

  await tx.query(
    `insert into public.lead_imports (id, organization_id, file_name, duplicate_mode, total_rows, created_count, updated_count, skipped_count, failed_count, errors)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
    [importId, orgId, input.fileName ?? null, input.duplicateMode, result.totalRows, result.created, result.updated, result.skipped, result.failed, JSON.stringify(result.errors)],
  );
  return result;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
/** Quotes a CSV cell and neutralizes spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = Array.isArray(value) ? value.join(';') : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function exportLeadsCsv(tx: Queryable, orgId: string, rows: Array<Record<string, any>>): Promise<string> {
  const fields = await customFields(tx, orgId);
  const values = rows.length
    ? (
        await tx.query<{ lead_id: string; key: string; value: unknown }>(
          `select v.lead_id, f.key, v.value from public.lead_custom_values v join public.lead_custom_fields f on f.id = v.field_id
            where v.lead_id = any ($1::uuid[])`,
          [rows.map((r) => r.id)],
        )
      ).rows
    : [];
  const header = [...LEAD_CSV_COLUMNS, 'assigned_to_email', 'score', 'next_follow_up_at', 'created_at', ...fields.map((f) => f.key)];
  const lines = [header.join(',')];
  for (const r of rows) {
    const record: Record<string, unknown> = {
      first_name: r.c_first_name, last_name: r.c_last_name, email: r.c_email, phone: r.c_phone, company: r.c_company,
      job_title: r.c_job_title, city: r.c_city, region: r.c_region, country_code: r.c_country_code, title: r.title,
      stage: r.stage_name, source: r.source_name, tags: (r.tags ?? []).map((t: { name: string }) => t.name),
      requirements: r.requirements, budget_amount: r.budget_amount, budget_currency: r.budget_currency, location: r.location,
      purchase_timeline: r.purchase_timeline, utm_source: r.utm_source, utm_medium: r.utm_medium, utm_campaign: r.utm_campaign,
      utm_term: r.utm_term, utm_content: r.utm_content, assigned_to_email: r.assignee_email, score: r.score,
      next_follow_up_at: r.next_follow_up_at ? new Date(r.next_follow_up_at).toISOString() : null,
      created_at: new Date(r.created_at).toISOString(),
    };
    for (const f of fields) record[f.key] = values.find((v) => v.lead_id === r.id && v.key === f.key)?.value;
    lines.push(header.map((h) => csvCell(record[h])).join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
