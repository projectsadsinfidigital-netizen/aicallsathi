/**
 * Lead form ingestion (Meta lead ads, Google Ads lead forms).
 *  - Meta: the "leadgen" webhook carries {leadgen_id, page_id, form_id, ad_id};
 *    the answers are read with GET {GRAPH}/{leadgen_id} → {field_data:[{name, values[]}]}.
 *  - Google: the webhook POSTs {lead_id, form_id, campaign_id, google_key, is_test,
 *    user_column_data:[{column_id, column_name, string_value}]}.
 * Idempotent per (account, external id). Form leads are never called or messaged
 * automatically, and no consent record is created from a form submission.
 */
import { mapDatabaseError, type Queryable } from '@voxlead/database';
import { createLead, withSavepoint } from '../crm/service.js';
import { GRAPH } from '../integrations/providers.js';

export interface FormLead {
  orgId: string;
  accountId: string;
  provider: 'meta_lead_ads' | 'google_ads_leads';
  externalId: string;
  formId: string | null;
  campaignRef: string | null;
  isTest: boolean;
  fields: { firstName?: string; lastName?: string; fullName?: string; email?: string; phone?: string; company?: string; jobTitle?: string; city?: string };
  /** Other answers ("question → answer"), kept in the lead's requirements. */
  extra: Array<[string, string]>;
}

const META_KEYS: Record<string, keyof FormLead['fields']> = {
  full_name: 'fullName', first_name: 'firstName', last_name: 'lastName', email: 'email', work_email: 'email', phone_number: 'phone', work_phone_number: 'phone',
  company_name: 'company', job_title: 'jobTitle', city: 'city',
};
const GOOGLE_KEYS: Record<string, keyof FormLead['fields']> = {
  FULL_NAME: 'fullName', FIRST_NAME: 'firstName', LAST_NAME: 'lastName', EMAIL: 'email', WORK_EMAIL: 'email', PHONE_NUMBER: 'phone', WORK_PHONE: 'phone',
  COMPANY_NAME: 'company', JOB_TITLE: 'jobTitle', CITY: 'city',
};

export function mapMetaFields(fieldData: Array<{ name?: string; values?: unknown[] }>) {
  const fields: FormLead['fields'] = {};
  const extra: Array<[string, string]> = [];
  for (const f of fieldData ?? []) {
    const value = String(f.values?.[0] ?? '').trim();
    if (!f.name || !value) continue;
    const key = META_KEYS[f.name];
    if (key && !fields[key]) fields[key] = value;
    else extra.push([f.name, value]);
  }
  return { fields, extra };
}

export function mapGoogleFields(columns: Array<{ column_id?: string; column_name?: string; string_value?: string }>) {
  const fields: FormLead['fields'] = {};
  const extra: Array<[string, string]> = [];
  for (const c of columns ?? []) {
    const value = String(c.string_value ?? '').trim();
    if (!value) continue;
    const key = c.column_id ? GOOGLE_KEYS[c.column_id] : undefined;
    if (key && !fields[key]) fields[key] = value;
    else extra.push([c.column_name ?? c.column_id ?? 'answer', value]);
  }
  return { fields, extra };
}

/** Reads a Meta lead's answers with the customer's Page token. */
export async function fetchMetaLead(fetchImpl: typeof fetch, token: string, leadgenId: string): Promise<{ ok: true; fieldData: Array<{ name?: string; values?: unknown[] }>; isTest: boolean } | { ok: false; message: string }> {
  try {
    const res = await fetchImpl(`${GRAPH}/${encodeURIComponent(leadgenId)}?fields=field_data,created_time,is_organic,form_id`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.status !== 200) return { ok: false, message: `Meta: ${String(json.error?.message ?? `HTTP ${res.status}`).slice(0, 300)}` };
    return { ok: true, fieldData: Array.isArray(json.field_data) ? json.field_data : [], isTest: false };
  } catch {
    return { ok: false, message: 'Meta could not be reached.' };
  }
}

export async function recordFailedSubmission(tx: Queryable, s: Omit<FormLead, 'fields' | 'extra'>, error: string) {
  await tx.query(
    `insert into public.lead_form_submissions (organization_id, provider_account_id, provider, external_id, form_id, campaign_ref, is_test, status, error)
     values ($1, $2, $3, $4, $5, $6, $7, 'failed', $8) on conflict (provider_account_id, external_id) do nothing`,
    [s.orgId, s.accountId, s.provider, s.externalId, s.formId, s.campaignRef, s.isTest, error.slice(0, 500)],
  );
}

/** Creates the lead (or links the existing open lead) and records the submission. */
export async function ingestFormLead(tx: Queryable, s: FormLead): Promise<{ status: 'created' | 'duplicate' | 'failed' | 'already_received'; leadId: string | null }> {
  const seen = (await tx.query<{ status: string; lead_id: string | null }>(`select status, lead_id from public.lead_form_submissions where provider_account_id = $1 and external_id = $2`, [s.accountId, s.externalId])).rows[0];
  if (seen) return { status: 'already_received', leadId: seen.lead_id };

  const f = s.fields;
  let first = f.firstName ?? null;
  let last = f.lastName ?? null;
  if (!first && f.fullName) {
    const [a, ...b] = f.fullName.split(/\s+/);
    first = a ?? null;
    last ??= b.join(' ') || null;
  }
  const sourceKey = s.provider === 'meta_lead_ads' ? 'meta_ads' : 'google_ads';
  const sourceId = (await tx.query<{ id: string }>(`select id from public.lead_sources where organization_id = $1 and key = $2`, [s.orgId, sourceKey])).rows[0]?.id ?? null;
  const requirements = s.extra.length ? s.extra.map(([q, a]) => `${q.replace(/_/g, ' ')}: ${a}`).join('\n').slice(0, 5000) : undefined;
  const input = (phone: string | null) => ({
    contact: { firstName: first, lastName: last, email: f.email?.toLowerCase() ?? null, phone, company: f.company ?? null, jobTitle: f.jobTitle ?? null, city: f.city ?? null },
    title: `${s.provider === 'meta_lead_ads' ? 'Meta' : 'Google Ads'} lead form${s.isTest ? ' (test)' : ''}`,
    sourceId,
    requirements,
    utmSource: s.provider === 'meta_lead_ads' ? 'facebook' : 'google',
    utmMedium: 'lead_form',
    utmCampaign: s.campaignRef ?? undefined,
  });

  let status: 'created' | 'duplicate' | 'failed' = 'created';
  let leadId: string | null = null;
  let error: string | null = null;
  try {
    try {
      leadId = await withSavepoint(tx, () => createLead(tx, s.orgId, input(f.phone ?? null) as never));
    } catch (e) {
      // Keep the lead even if the phone number cannot be parsed (the raw value goes to requirements).
      if ((e as { code?: string }).code !== 'INVALID_PHONE' || !f.phone) throw e;
      const i = input(null);
      i.requirements = [`phone (unparsed): ${f.phone}`, requirements].filter(Boolean).join('\n');
      leadId = await withSavepoint(tx, () => createLead(tx, s.orgId, i as never));
    }
  } catch (e) {
    const code = (e as { code?: string }).code ?? mapDatabaseError(e)?.code;
    if (code === 'DUPLICATE_LEAD') {
      status = 'duplicate';
      leadId = ((e as { details?: { leadId?: string } }).details?.leadId as string) ?? null;
    } else {
      status = 'failed';
      error = code ?? (e instanceof Error ? e.message : 'Could not create the lead');
    }
  }
  await tx.query(
    `insert into public.lead_form_submissions (organization_id, provider_account_id, provider, external_id, form_id, campaign_ref, is_test, status, lead_id, error)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [s.orgId, s.accountId, s.provider, s.externalId, s.formId, s.campaignRef, s.isTest, status, leadId, error?.slice(0, 500) ?? null],
  );
  if (status === 'duplicate' && leadId) {
    await tx.query(`insert into public.activities (organization_id, lead_id, activity_type, metadata) values ($1, $2, 'lead.form_resubmitted', $3::jsonb)`, [s.orgId, leadId, JSON.stringify({ provider: s.provider, formId: s.formId })]);
  }
  return { status, leadId };
}
