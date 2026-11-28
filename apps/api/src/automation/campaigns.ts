/**
 * Campaign dialer. Runs on the scheduler tick. It only dials campaigns a user
 * started, inside the campaign's calling window, up to its concurrency, and every
 * single dial passes the compliance guard at that moment. Leads are claimed with
 * SKIP LOCKED so several API instances never dial the same lead twice.
 */
import { createHash } from 'node:crypto';
import { withServiceContext } from '@voxlead/database';
import type { AppDeps } from '../types.js';
import { inWindow } from './time.js';

type Row = Record<string, any>;
const ACTIVE_LEAD = ['pending', 'in_progress', 'retry_wait'];
/** Reasons that only mean "not right now" — the lead is retried later instead of skipped. */
const TRANSIENT = ['calling_window', 'usage_limits'];

interface Claim {
  campaign: Row;
  cl: Row;
  lead: { id: string; contact_id: string; phone: string | null; do_not_contact: boolean };
}

export async function runCampaigns(deps: AppDeps, now = new Date()): Promise<{ dialed: number; blocked: number }> {
  const meta = { requestId: 'scheduler:campaigns' };
  const claims = await withServiceContext(deps.db, meta, async (tx) => {
    await tx.query(
      `update public.campaigns set status = 'running', started_at = coalesce(started_at, now())
        where status = 'scheduled' and (start_at is null or start_at <= $1)`,
      [now],
    );
    const campaigns = (await tx.query<Row>(`select * from public.campaigns where status = 'running' order by created_at for update skip locked`)).rows;
    const out: Claim[] = [];
    for (const c of campaigns) {
      const remaining = (await tx.query<{ n: number }>(`select count(*)::int n from public.campaign_leads where campaign_id = $1 and status = any ($2::text[])`, [c.id, ACTIVE_LEAD])).rows[0]!.n;
      if (remaining === 0) {
        await tx.query(`update public.campaigns set status = 'completed' where id = $1`, [c.id]);
        continue;
      }
      if (!inWindow(now, c.timezone, String(c.window_start), String(c.window_end), c.window_days)) continue;
      const active = (await tx.query<{ n: number }>(`select count(*)::int n from public.campaign_leads where campaign_id = $1 and status = 'in_progress'`, [c.id])).rows[0]!.n;
      const slots = c.concurrency - active;
      if (slots <= 0) continue;
      const due = (
        await tx.query<Row>(
          `select cl.*, l.contact_id, ct.phone, ct.do_not_contact from public.campaign_leads cl
             join public.leads l on l.id = cl.lead_id and l.deleted_at is null
             join public.contacts ct on ct.id = l.contact_id
            where cl.campaign_id = $1 and cl.status in ('pending','retry_wait') and (cl.next_attempt_at is null or cl.next_attempt_at <= $2)
            order by cl.added_at limit $3 for update of cl skip locked`,
          [c.id, now, slots],
        )
      ).rows;
      for (const cl of due) {
        await tx.query(`update public.campaign_leads set status = 'in_progress', attempts = attempts + 1 where id = $1`, [cl.id]);
        out.push({ campaign: c, cl: { ...cl, attempts: cl.attempts + 1 }, lead: { id: cl.lead_id, contact_id: cl.contact_id, phone: cl.phone, do_not_contact: cl.do_not_contact } });
      }
    }
    return out;
  });

  let dialed = 0;
  let blocked = 0;
  for (const { campaign: c, cl, lead } of claims) {
    const agent = await withServiceContext(deps.db, meta, async (tx) =>
      (await tx.query<Row>(`select a.id, a.current_version_id as version_id, v.config from public.agents a join public.agent_versions v on v.id = a.current_version_id where a.id = $1 and a.status = 'published'`, [c.agent_id])).rows[0],
    );
    try {
      if (!agent) throw Object.assign(new Error('Agent is not published'), { code: 'AGENT_NOT_PUBLISHED' });
      const callId = await deps.voice!.startCall(
        { orgId: c.organization_id, userId: c.created_by, meta },
        { providerAccountId: c.provider_account_id, fromNumberId: c.from_number_id },
        lead,
        agent as never,
        { mode: 'campaign', campaignId: c.id, countryCode: c.country_code, window: { timezone: c.timezone, start: String(c.window_start), end: String(c.window_end), days: c.window_days }, extraFeature: 'campaign_management' },
      );
      dialed++;
      await withServiceContext(deps.db, meta, async (tx) => {
        await tx.query(`update public.campaign_leads set last_call_id = $2 where id = $1`, [cl.id, callId]);
        await tx.query(`insert into public.campaign_attempts (organization_id, campaign_id, campaign_lead_id, call_id, attempt_no, result) values ($1, $2, $3, $4, $5, 'dialed')`, [c.organization_id, c.id, cl.id, callId, cl.attempts]);
      });
      await simulateIfMock(deps, callId, cl.lead_id, cl.attempts);
    } catch (e) {
      const err = e as { code?: string; message?: string; details?: { reasons?: string[]; checks?: Array<{ name: string; ok: boolean }> } };
      blocked++;
      const failed = err.details?.checks?.filter((x) => !x.ok).map((x) => x.name) ?? [];
      const transient = err.code === 'TOO_MANY_ACTIVE_CALLS' || (failed.length > 0 && failed.every((n) => TRANSIENT.includes(n)));
      const reasons = err.details?.reasons ?? [err.message ?? err.code ?? 'Error'];
      await withServiceContext(deps.db, meta, async (tx) => {
        await tx.query(
          `update public.campaign_leads set status = $2, attempts = case when $3 then attempts - 1 else attempts end,
                  next_attempt_at = case when $3 then now() + interval '15 minutes' else null end, skip_reasons = $4
            where id = $1`,
          [cl.id, transient ? 'retry_wait' : 'skipped', transient, reasons],
        );
        await tx.query(`insert into public.campaign_attempts (organization_id, campaign_id, campaign_lead_id, attempt_no, result, reasons) values ($1, $2, $3, $4, $5, $6)`, [
          c.organization_id,
          c.id,
          cl.id,
          cl.attempts,
          err.code === 'COMMUNICATION_BLOCKED' || err.code === 'DO_NOT_CONTACT' ? 'blocked' : 'error',
          reasons,
        ]);
      });
    }
  }
  return { dialed, blocked };
}

/**
 * Simulator lines in campaigns: the call plays out automatically with a
 * deterministic outcome per lead+attempt (answered / no answer / busy), clearly
 * labelled SIMULATED, so retries and reporting can be tested without phones.
 */
async function simulateIfMock(deps: AppDeps, callId: string, leadId: string, attempt: number) {
  await withServiceContext(deps.db, { requestId: 'scheduler:simulator' }, async (tx) => {
    const call = (await tx.query<Row>(`select provider, status from public.calls where id = $1`, [callId])).rows[0];
    if (call?.provider !== 'mock' || call.status !== 'in_progress') return;
    const bucket = createHash('sha256').update(`${leadId}:${attempt}`).digest()[0]! % 4;
    if (bucket === 0) return deps.voice!.applyStatus(tx, callId, 'no_answer', { source: 'simulator' });
    if (bucket === 1) return deps.voice!.applyStatus(tx, callId, 'busy', { source: 'simulator' });
    await deps.voice!.takeTurn(tx, callId, "Yes, I'm interested. Please call me back tomorrow at 11 am.");
    await deps.voice!.applyStatus(tx, callId, 'completed', { source: 'simulator' });
  });
}
