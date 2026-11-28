/**
 * Workflow engine. Events come from the automation_events outbox (written by
 * database triggers in the same transaction as the change). Each matching
 * active workflow gets an execution pinned to its current version. Executions
 * keep a cursor (stack of remaining step lists) so delays and retries resume
 * exactly where they stopped. Loop protection: a workflow never reacts to events
 * its own execution caused, and causal chains deeper than 3 are dropped.
 * Communication actions (calls) pass the full compliance guard at run time.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { withServiceContext, type Queryable } from '@voxlead/database';
import type { WorkflowCondition, WorkflowStep } from '@voxlead/shared-types';
import { createLead, updateLead } from '../crm/service.js';
import type { AppDeps } from '../types.js';
import { bookAppointment, firstFreeSlot } from './appointments.js';
import { COMMUNICATION_ACTIONS, SUGGESTED_CALLING_WINDOWS } from '@voxlead/shared-types';
import { sendMessage } from '../messaging/service.js';

type Row = Record<string, any>;
const MAX_DEPTH = 3;
const MAX_STEPS_PER_RUN = 100;
const MAX_RETRIES = 3;

class StepError extends Error {
  constructor(message: string, readonly permanent = false) {
    super(message);
  }
}

async function log(tx: Queryable, exec: Row, step: WorkflowStep | null, status: string, message: string | null) {
  await tx.query(`insert into public.workflow_execution_logs (organization_id, execution_id, step_id, step_type, status, message) values ($1, $2, $3, $4, $5, $6)`, [
    exec.organization_id,
    exec.id,
    step?.id ?? null,
    step ? (step.type === 'action' ? `action:${step.action}` : step.type) : 'execution',
    status,
    message?.slice(0, 1000) ?? null,
  ]);
}

/** Turns pending automation events into executions. */
export async function dispatchEvents(deps: AppDeps, limit = 100): Promise<number> {
  return withServiceContext(deps.db, { requestId: 'scheduler:workflows' }, async (tx) => {
    const events = (await tx.query<Row>(`select * from public.automation_events where processed_at is null order by created_at limit $1 for update skip locked`, [limit])).rows;
    for (const ev of events) {
      const causer = ev.caused_by_execution ? (await tx.query<{ workflow_id: string }>(`select workflow_id from public.workflow_executions where id = $1`, [ev.caused_by_execution])).rows[0]?.workflow_id : null;
      if (ev.depth <= MAX_DEPTH) {
        const wfs = (
          await tx.query<Row>(
            `select w.id, w.current_version_id, v.definition from public.workflows w join public.workflow_versions v on v.id = w.current_version_id
              where w.organization_id = $1 and w.status = 'active' and w.trigger_type = $2 and ($3::uuid is null or w.id <> $3)
                and ($2 <> 'webhook.received' or w.id = $4)
                -- Only events that happened after the workflow was first published.
                and $5::timestamptz >= (select min(published_at) from public.workflow_versions fv where fv.workflow_id = w.id)`,
            [ev.organization_id, ev.event_type, causer ?? null, ev.entity_id, ev.created_at],
          )
        ).rows;
        for (const wf of wfs) {
          await tx.query(
            `insert into public.workflow_executions (organization_id, workflow_id, version_id, event_id, lead_id, status, cursor, context, depth, resume_at)
             values ($1, $2, $3, $4, $5, 'running', $6::jsonb, $7::jsonb, $8, now())`,
            [ev.organization_id, wf.id, wf.current_version_id, ev.id, ev.lead_id, JSON.stringify([wf.definition.steps ?? []]), JSON.stringify({ event: { type: ev.event_type, payload: ev.payload } }), ev.depth],
          );
        }
      }
      await tx.query(`update public.automation_events set processed_at = now() where id = $1`, [ev.id]);
    }
    return events.length;
  });
}

/** Runs due executions (running, or waiting with resume_at passed). */
export async function runDueExecutions(deps: AppDeps, limit = 25): Promise<number> {
  const ids = await withServiceContext(deps.db, { requestId: 'scheduler:workflows' }, async (tx) =>
    (
      await tx.query<{ id: string }>(
        `select id from public.workflow_executions where status in ('running','waiting') and (resume_at is null or resume_at <= now()) order by resume_at nulls first limit $1`,
        [limit],
      )
    ).rows.map((r) => r.id),
  );
  for (const id of ids) await runExecution(deps, id);
  return ids.length;
}

/**
 * Runs an execution until it waits, finishes or fails. Call steps are performed
 * between transactions (the call service manages its own), then the result is
 * logged and the run continues.
 */
export async function runExecution(deps: AppDeps, executionId: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const pending = await runOnce(deps, executionId);
    if (!pending) return;
    const outcome = pending.step.action === 'call' ? await performCall(deps, pending.exec, pending.wf, pending.step) : await performMessage(deps, pending.exec, pending.wf, pending.step);
    await withServiceContext(deps.db, { requestId: `workflow:${executionId}` }, async (tx) => {
      const exec = (await tx.query<Row>(`select * from public.workflow_executions where id = $1 for update`, [executionId])).rows[0]!;
      const cursor: WorkflowStep[][] = exec.cursor;
      const frame = cursor[cursor.length - 1];
      if (frame?.[0]?.id === pending.step.id) frame.shift();
      if (outcome.retry && exec.retries < MAX_RETRIES) {
        if (frame) frame.unshift(pending.step);
        await tx.query(`update public.workflow_executions set status = 'waiting', cursor = $2::jsonb, retries = retries + 1, resume_at = now() + make_interval(mins => $3) where id = $1`, [exec.id, JSON.stringify(cursor), 2 ** exec.retries]);
        await log(tx, exec, pending.step, 'failed', `${outcome.message} — retrying`);
        return;
      }
      await tx.query(`update public.workflow_executions set status = 'running', cursor = $2::jsonb, retries = 0, resume_at = now() where id = $1`, [exec.id, JSON.stringify(cursor)]);
      await log(tx, exec, pending.step, outcome.status, outcome.message);
    });
    if (outcome.retry) return;
  }
}

async function performCall(deps: AppDeps, exec: Row, wf: Row, step: Extract<WorkflowStep, { type: 'action' }>): Promise<{ status: string; message: string; retry?: boolean }> {
  const p = step.params ?? {};
  const org = exec.organization_id as string;
  if (!deps.voice) return { status: 'failed', message: 'Voice service unavailable' };
  const prep = await withServiceContext(deps.db, { requestId: `workflow:${exec.id}` }, async (tx) => ({
    lead: await leadRow(tx, exec),
    agent: (await tx.query<Row>(`select a.id, a.current_version_id as version_id, v.config from public.agents a join public.agent_versions v on v.id = a.current_version_id where a.id = $1 and a.organization_id = $2 and a.status = 'published'`, [p.agentId, org])).rows[0],
    org: (await tx.query<Row>(`select country_code, default_timezone from public.organizations where id = $1`, [org])).rows[0]!,
  }));
  if (!prep.lead) return { status: 'skipped', message: 'Skipped: no lead for this event' };
  if (!prep.agent) return { status: 'failed', message: 'Agent not published' };
  const suggested = SUGGESTED_CALLING_WINDOWS[prep.org.country_code ?? 'IN'] ?? SUGGESTED_CALLING_WINDOWS.IN!;
  try {
    // Consent and every other check run again now, even though the workflow was authorized earlier.
    const callId = await deps.voice.startCall(
      { orgId: org, userId: wf.created_by, meta: { requestId: `workflow:${exec.id}` } },
      { providerAccountId: String(p.providerAccountId), fromNumberId: String(p.fromNumberId) },
      { id: prep.lead.id, contact_id: prep.lead.contact_id, phone: prep.lead.phone, do_not_contact: prep.lead.do_not_contact },
      prep.agent as never,
      { mode: 'workflow', window: { timezone: prep.org.default_timezone, start: suggested.start, end: suggested.end, days: [1, 2, 3, 4, 5, 6] } },
    );
    return { status: 'ok', message: `Call started (${callId})` };
  } catch (e) {
    const err = e as { code?: string; details?: { reasons?: string[] }; message?: string };
    if (err.code === 'COMMUNICATION_BLOCKED') return { status: 'blocked', message: `Blocked: ${(err.details?.reasons ?? []).join('; ')}` };
    if (err.code === 'DO_NOT_CONTACT') return { status: 'blocked', message: 'Blocked: contact is marked Do Not Contact' };
    if (err.code === 'TOO_MANY_ACTIVE_CALLS') return { status: 'failed', message: 'Too many active calls', retry: true };
    return { status: 'failed', message: err.message ?? 'Call failed' };
  }
}

/** WhatsApp / SMS / email from a workflow: consent and every other check run again now. */
async function performMessage(deps: AppDeps, exec: Row, wf: Row, step: Extract<WorkflowStep, { type: 'action' }>): Promise<{ status: string; message: string; retry?: boolean }> {
  const p = step.params ?? {};
  if (!exec.lead_id) return { status: 'skipped', message: 'Skipped: no lead for this event' };
  const channel = step.action === 'send_whatsapp' ? 'whatsapp' : step.action === 'send_sms' ? 'sms' : 'email';
  try {
    const r = await sendMessage(deps, {
      orgId: exec.organization_id,
      actorUserId: wf.created_by,
      channel,
      providerAccountId: String(p.providerAccountId ?? ''),
      leadId: exec.lead_id,
      fromNumberId: str(p.fromNumberId) ?? undefined,
      templateId: str(p.templateId) ?? undefined,
      text: str(p.text) ?? undefined,
      subject: str(p.subject) ?? undefined,
      mode: 'workflow',
      workflowExecutionId: exec.id,
      requestId: `workflow:${exec.id}`,
    });
    if (r.blocked) return { status: 'blocked', message: `Blocked: ${r.check.reasons.join('; ')}` };
    if (r.message.status === 'failed') return { status: 'failed', message: r.message.error ?? 'Sending failed', retry: r.retryable };
    return { status: 'ok', message: `${channel === 'whatsapp' ? 'WhatsApp' : channel === 'sms' ? 'SMS' : 'Email'} ${r.message.status} (${r.message.id})` };
  } catch (e) {
    return { status: 'failed', message: e instanceof Error ? e.message : 'Sending failed' };
  }
}

async function runOnce(deps: AppDeps, executionId: string): Promise<{ exec: Row; wf: Row; step: Extract<WorkflowStep, { type: 'action' }> } | null> {
  return withServiceContext(deps.db, { requestId: `workflow:${executionId}` }, async (tx) => {
    const exec = (await tx.query<Row>(`select * from public.workflow_executions where id = $1 and status in ('running','waiting') for update skip locked`, [executionId])).rows[0];
    if (!exec) return null;
    const wf = (await tx.query<Row>(`select * from public.workflows where id = $1`, [exec.workflow_id])).rows[0];
    if (!wf || wf.status !== 'active') {
      if (wf?.status === 'paused') return null; // resumes when the workflow is resumed
      await tx.query(`update public.workflow_executions set status = 'canceled', finished_at = now() where id = $1`, [exec.id]);
      await log(tx, exec, null, 'skipped', `Workflow is ${wf?.status ?? 'deleted'}`);
      return null;
    }
    // Events emitted by this execution's actions carry its id (loop protection).
    await tx.query(`select set_config('voxlead.workflow_execution', $1, true), set_config('voxlead.workflow_depth', $2, true)`, [exec.id, String(exec.depth)]);
    const cursor: WorkflowStep[][] = exec.cursor;
    let steps = 0;
    while (cursor.length) {
      const frame = cursor[cursor.length - 1]!;
      if (!frame.length) {
        cursor.pop();
        continue;
      }
      if (++steps > MAX_STEPS_PER_RUN) break;
      const step = frame[0]!;
      if (step.type === 'delay') {
        frame.shift();
        await tx.query(`update public.workflow_executions set status = 'waiting', cursor = $2::jsonb, resume_at = now() + make_interval(mins => $3), retries = 0 where id = $1`, [exec.id, JSON.stringify(cursor), step.minutes]);
        await log(tx, exec, step, 'waiting', `Waiting ${step.minutes} min`);
        return null;
      }
      if (step.type === 'condition') {
        frame.shift();
        const result = await evaluate(tx, exec, step.condition);
        cursor.push(result ? step.then : step.else);
        await log(tx, exec, step, 'ok', `${step.condition.field} ${step.condition.op} ${step.condition.value ?? ''} → ${result ? 'yes' : 'no'}`);
        continue;
      }
      if ((COMMUNICATION_ACTIONS as readonly string[]).includes(step.action)) {
        // Performed outside this transaction (see runExecution).
        await tx.query(`update public.workflow_executions set cursor = $2::jsonb where id = $1`, [exec.id, JSON.stringify(cursor)]);
        return { exec, wf, step };
      }
      try {
        const message = await runAction(deps, tx, exec, wf, step);
        frame.shift();
        await tx.query(`update public.workflow_executions set retries = 0 where id = $1`, [exec.id]);
        await log(tx, exec, step, message.startsWith('Blocked') ? 'blocked' : message.startsWith('Skipped') ? 'skipped' : 'ok', message);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        const permanent = error instanceof StepError && error.permanent;
        if (!permanent && exec.retries < MAX_RETRIES) {
          const delay = 2 ** exec.retries;
          await tx.query(`update public.workflow_executions set status = 'waiting', cursor = $2::jsonb, retries = retries + 1, resume_at = now() + make_interval(mins => $3) where id = $1`, [
            exec.id,
            JSON.stringify(cursor),
            delay,
          ]);
          await log(tx, exec, step, 'failed', `${message} — retrying in ${delay} min`);
          return null;
        }
        await tx.query(`update public.workflow_executions set status = 'failed', error = $2, cursor = $3::jsonb, finished_at = now() where id = $1`, [exec.id, message.slice(0, 1000), JSON.stringify(cursor)]);
        await log(tx, exec, step, 'failed', message);
        return null;
      }
    }
    const done = cursor.every((f) => f.length === 0);
    await tx.query(`update public.workflow_executions set status = $2, cursor = $3::jsonb, resume_at = case when $2 = 'running' then now() else null end, finished_at = case when $2 = 'completed' then now() end where id = $1`, [
      exec.id,
      done ? 'completed' : 'running',
      JSON.stringify(done ? [] : cursor),
    ]);
    if (done) await log(tx, exec, null, 'ok', 'Completed');
    return null;
  });
}

async function leadRow(tx: Queryable, exec: Row) {
  if (!exec.lead_id) return null;
  return (
    await tx.query<Row>(
      `select l.*, s.key as stage_key, src.key as source_key, c.phone, c.do_not_contact,
              coalesce((select array_agg(t.id::text) from public.lead_tag_links tl join public.lead_tags t on t.id = tl.tag_id where tl.lead_id = l.id), '{}') as tag_ids
         from public.leads l join public.contacts c on c.id = l.contact_id join public.lead_stages s on s.id = l.stage_id left join public.lead_sources src on src.id = l.source_id
        where l.id = $1 and l.deleted_at is null`,
      [exec.lead_id],
    )
  ).rows[0];
}

export async function evaluate(tx: Queryable, exec: Row, c: WorkflowCondition): Promise<boolean> {
  const lead = await leadRow(tx, exec);
  const actual: unknown = (() => {
    switch (c.field) {
      case 'stage': return lead?.stage_key;
      case 'score': return lead?.score;
      case 'source': return lead?.source_key;
      case 'tag': return lead?.tag_ids ?? [];
      case 'assigned': return lead?.assigned_to;
      case 'location': return lead?.location;
      case 'purchase_timeline': return lead?.purchase_timeline;
      case 'appointment_interest': return lead?.appointment_interest;
      case 'last_call_outcome': return lead?.last_call_outcome;
      case 'event.status': return exec.context?.event?.payload?.status;
    }
  })();
  const v = c.value;
  switch (c.op) {
    case 'is_set': return actual !== null && actual !== undefined && actual !== '' && !(Array.isArray(actual) && !actual.length);
    case 'not_set': return actual === null || actual === undefined || actual === '' || (Array.isArray(actual) && !actual.length);
    case 'eq': return Array.isArray(actual) ? actual.includes(String(v)) : String(actual) === String(v);
    case 'neq': return Array.isArray(actual) ? !actual.includes(String(v)) : String(actual) !== String(v);
    case 'contains': return String(actual ?? '').toLowerCase().includes(String(v ?? '').toLowerCase());
    case 'gt': return Number(actual) > Number(v);
    case 'gte': return Number(actual) >= Number(v);
    case 'lt': return Number(actual) < Number(v);
    case 'lte': return Number(actual) <= Number(v);
  }
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

async function runAction(deps: AppDeps, tx: Queryable, exec: Row, wf: Row, step: Extract<WorkflowStep, { type: 'action' }>): Promise<string> {
  const p = step.params ?? {};
  const org = exec.organization_id as string;
  const needLead = async () => {
    const lead = await leadRow(tx, exec);
    if (!lead) throw new StepError('Skipped: no lead for this event', true);
    return lead;
  };
  switch (step.action) {
    case 'add_tag':
    case 'remove_tag': {
      const lead = await needLead();
      const tag = (await tx.query(`select id from public.lead_tags where id = $1 and organization_id = $2`, [p.tagId, org])).rows[0];
      if (!tag) throw new StepError('Tag not found', true);
      if (step.action === 'add_tag') await tx.query(`insert into public.lead_tag_links (lead_id, tag_id, organization_id) values ($1, $2, $3) on conflict do nothing`, [lead.id, p.tagId, org]);
      else await tx.query(`delete from public.lead_tag_links where lead_id = $1 and tag_id = $2`, [lead.id, p.tagId]);
      return step.action === 'add_tag' ? 'Tag added' : 'Tag removed';
    }
    case 'set_stage': {
      const lead = await needLead();
      await updateLead(tx, org, lead.id, { stageId: str(p.stageId) ?? undefined });
      return 'Stage changed';
    }
    case 'assign': {
      const lead = await needLead();
      await updateLead(tx, org, lead.id, { assignedTo: str(p.userId) });
      return p.userId ? 'Lead assigned' : 'Lead unassigned';
    }
    case 'update_lead': {
      const lead = await needLead();
      const allowed = ['title', 'purchaseTimeline', 'appointmentInterest', 'lastCallOutcome', 'requirements', 'location'] as const;
      const patch = Object.fromEntries(Object.entries((p.fields ?? {}) as Record<string, unknown>).filter(([k]) => (allowed as readonly string[]).includes(k)));
      if (!Object.keys(patch).length) throw new StepError('Nothing to update', true);
      await updateLead(tx, org, lead.id, patch);
      return `Updated ${Object.keys(patch).join(', ')}`;
    }
    case 'create_task':
    case 'notify': {
      const lead = exec.lead_id ? await leadRow(tx, exec) : null;
      const assignee = str(p.userId) ?? lead?.assigned_to ?? wf.created_by;
      const title = step.action === 'notify' ? `🔔 ${str(p.message) ?? 'Workflow notification'}` : str(p.title) ?? 'Follow up';
      await tx.query(
        `insert into public.tasks (organization_id, lead_id, title, task_type, priority, due_at, assigned_to, created_by)
         values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6), $7, $8)`,
        [org, lead?.id ?? null, title.slice(0, 200), step.action === 'notify' ? 'other' : 'follow_up', step.action === 'notify' ? 'high' : 'normal', Number(p.dueInMinutes ?? 0), assignee, wf.created_by],
      );
      return step.action === 'notify' ? 'Notification task created' : 'Task created';
    }
    case 'create_lead': {
      const payload = exec.context?.event?.payload ?? {};
      try {
        const id = await createLead(tx, org, {
          contact: { firstName: str(payload.firstName) ?? str(payload.name), lastName: str(payload.lastName), email: str(payload.email), phone: str(payload.phone), company: str(payload.company) },
          title: str(payload.title),
          requirements: str(payload.message),
        } as never);
        await tx.query(`update public.workflow_executions set lead_id = $2 where id = $1`, [exec.id, id]);
        exec.lead_id = id;
        return 'Lead created';
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === 'DUPLICATE_LEAD' || code === 'DUPLICATE_CONTACT') return 'Skipped: lead already exists';
        throw new StepError(e instanceof Error ? e.message : 'Could not create lead', true);
      }
    }
    case 'call':
    case 'send_whatsapp':
    case 'send_sms':
    case 'send_email':
      // Handled by performCall / performMessage between transactions.
      throw new StepError('Internal: call steps run outside transactions', true);
    case 'create_appointment': {
      const lead = await needLead();
      const cal = (await tx.query<Row>(`select * from public.calendars where id = $1 and organization_id = $2 and active`, [p.calendarId, org])).rows[0];
      if (!cal) throw new StepError('Calendar not found', true);
      const start = await firstFreeSlot(tx, cal, Number(p.minHoursAhead ?? 24), p.durationMinutes ? Number(p.durationMinutes) : undefined);
      if (!start) return 'Skipped: no free slot in the next 14 days';
      const id = await bookAppointment(tx, org, { calendarId: cal.id, leadId: lead.id, title: str(p.title) ?? 'Appointment', startsAt: start, durationMinutes: p.durationMinutes ? Number(p.durationMinutes) : undefined, source: 'workflow', createdBy: wf.created_by });
      return `Appointment ${id} booked for ${start.toISOString()}`;
    }
    case 'webhook': {
      const url = str(p.url);
      if (!url) throw new StepError('No URL', true);
      await assertPublicHttps(url);
      const lead = exec.lead_id ? await leadRow(tx, exec) : null;
      const res = await (deps.providerFetch ?? fetch)(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'VoxLead-Workflows/1.0', 'X-VoxLead-Workflow': wf.id },
        body: JSON.stringify({ workflowId: wf.id, executionId: exec.id, event: exec.context?.event ?? null, lead: lead ? { id: lead.id, stage: lead.stage_key, score: lead.score, title: lead.title } : null }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status >= 500 || res.status === 429) throw new StepError(`Webhook returned ${res.status}`);
      if (res.status >= 400) throw new StepError(`Webhook returned ${res.status}`, true);
      return `Webhook delivered (${res.status})`;
    }
  }
}

/** Blocks SSRF: https only, and every resolved address must be public. */
export async function assertPublicHttps(raw: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new StepError('Invalid URL', true);
  }
  if (url.protocol !== 'https:') throw new StepError('Webhook URLs must use https', true);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length) throw new StepError('Webhook host could not be resolved');
  if (addrs.some(isPrivateAddress)) throw new StepError('Webhook URLs must point to a public address', true);
}

export function isPrivateAddress(ip: string): boolean {
  if (ip.includes(':')) {
    const v = ip.toLowerCase();
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:') && isPrivateAddress(v.slice(7));
  }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
