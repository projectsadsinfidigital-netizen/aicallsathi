/**
 * Call orchestration. Calls are only ever started by an explicit user action
 * (POST /calls) or by an inbound call — never automatically. Status transitions
 * come from verified provider webhooks (or the simulator for mock calls), only
 * move forward, and terminal states trigger post-call processing exactly once.
 */
import { buildExtraction, buildKnowledge, replyTo, startConversation, type EngineState } from '@voxlead/agent-engine';
import { withServiceContext, type Database, type Queryable, type RequestMeta } from '@voxlead/database';
import { CALL_LANGUAGES_BY_PROVIDER, TERMINAL_CALL_STATUSES, type AgentConfig, type CallDisposition, type CallStatus, type ConversationExtraction, type TranscriptTurn } from '@voxlead/shared-types';
import { agentConfigSchema } from '@voxlead/validation';
import type { Logger } from 'pino';
import type { ApiConfig } from '../config.js';
import { updateLead } from '../crm/service.js';
import { HttpError, messageFor } from '../http/errors.js';
import { readCredentials } from '../integrations/credentials.js';
import { allowedEnvironments } from '../modules/integrations.js';
import { extractionToLeadPatch } from '../modules/agents.js';
import { CALLING_PROVIDERS, checkVoiceCommunication } from '../automation/guard.js';
import { createExotelCall, exotelCallbackToken } from './exotel.js';
import { createTwilioCall } from './twilio.js';

type Row = Record<string, any>;
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const RANK: Record<CallStatus, number> = { queued: 0, initiated: 1, ringing: 2, in_progress: 3, completed: 9, busy: 9, no_answer: 9, failed: 9, canceled: 9 };
export { CALLING_PROVIDERS } from '../automation/guard.js';

export interface VoiceDeps {
  db: Database;
  config: ApiConfig;
  logger: Logger;
  fetch: typeof fetch;
}

export interface Actor {
  orgId: string;
  userId: string;
  meta: RequestMeta;
}

export const parseAgentConfig = (raw: unknown): AgentConfig => agentConfigSchema.parse(raw ?? {}) as AgentConfig;

async function addEvent(tx: Queryable, call: Record<string, any>, source: string, eventType: string, status: string | null, payload: Record<string, unknown> = {}, dedupeKey?: string) {
  const { rows } = await tx.query(
    `insert into public.call_events (organization_id, call_id, source, event_type, status, payload, dedupe_key)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7) on conflict (call_id, dedupe_key) where dedupe_key is not null do nothing returning id`,
    [call.organization_id, call.id, source, eventType, status, JSON.stringify(payload), dedupeKey ?? null],
  );
  return rows.length > 0;
}

export class VoiceService {
  constructor(private readonly d: VoiceDeps) {}

  tx<T>(meta: RequestMeta, actorUserId: string | undefined, fn: (tx: Queryable) => Promise<T>) {
    return withServiceContext(this.d.db, meta, fn, { actorUserId });
  }

  private urls(callId: string) {
    const base = `${this.d.config.voice.publicApiUrl}/api/v1/webhooks/voice/twilio`;
    return { answer: `${base}/calls/${callId}/answer`, gather: `${base}/calls/${callId}/gather`, status: `${base}/status`, recording: `${base}/recording` };
  }

  /** Starts an outbound call. `lead` and `agent` were loaded under the caller's RLS context (so they are visible to them). */
  async startCall(
    actor: Actor,
    input: { providerAccountId: string; fromNumberId: string },
    lead: { id: string; contact_id: string; phone: string | null; do_not_contact: boolean },
    agent: { id: string; version_id: string; config: unknown },
    opts: {
      mode: 'manual' | 'campaign' | 'workflow';
      campaignId?: string;
      countryCode?: string | null;
      window?: { timezone: string; start: string; end: string; days: number[] } | null;
      extraFeature?: string;
    } = { mode: 'manual' },
  ): Promise<string> {
    if (!lead.phone) throw fail(422, 'CONTACT_HAS_NO_PHONE');
    if (lead.do_not_contact) throw fail(409, 'DO_NOT_CONTACT');
    const config = parseAgentConfig(agent.config);

    const prepared = await this.tx(actor.meta, actor.userId, async (tx) => {
      const acc = (await tx.query<Row>(`select * from public.provider_accounts where id = $1 and organization_id = $2`, [input.providerAccountId, actor.orgId])).rows[0];
      if (!acc || acc.status !== 'connected') throw fail(409, 'INTEGRATION_NOT_CONNECTED');
      if (!allowedEnvironments(this.d.config).includes(acc.environment)) throw fail(403, 'ENVIRONMENT_NOT_ALLOWED');
      if (!CALLING_PROVIDERS.includes(acc.provider)) throw fail(422, 'PROVIDER_CALLING_NOT_AVAILABLE');
      if (!(CALL_LANGUAGES_BY_PROVIDER[acc.provider] ?? []).includes(config.language)) throw fail(422, 'LANGUAGE_NOT_SUPPORTED_BY_PROVIDER', { language: config.language });
      const num = (await tx.query<Row>(`select * from public.phone_numbers where id = $1 and provider_account_id = $2 and status = 'active' and voice_enabled`, [input.fromNumberId, acc.id])).rows[0];
      if (!num) throw fail(422, 'INVALID_FROM_NUMBER');
      if (acc.provider !== 'mock' && !this.d.config.voice.publicApiUrl) throw fail(503, 'PUBLIC_API_URL_REQUIRED');
      if (acc.provider === 'exotel' && !acc.config?.appId) throw fail(422, 'EXOTEL_FLOW_REQUIRED');
      // Exotel carries the audio; the AI voice (speech-to-text + text-to-speech) is the customer's own Sarvam account.
      if (
        acc.provider === 'exotel' &&
        !(await tx.query(`select 1 from public.provider_accounts where organization_id = $1 and provider = 'sarvam' and status = 'connected' and environment = any ($2::text[])`, [actor.orgId, allowedEnvironments(this.d.config)])).rows[0]
      ) {
        throw fail(422, 'SARVAM_REQUIRED_FOR_AI_VOICE');
      }
      // Serialize per organization, then enforce the concurrency cap.
      await tx.query(`select 1 from public.organizations where id = $1 for update`, [actor.orgId]);
      // Calls with no final provider status after 2 hours are closed as failed (never as completed).
      const stale = await tx.query<{ id: string }>(
        `update public.calls set failure_reason = coalesce(failure_reason, 'No final status received from the provider within 2 hours.')
          where organization_id = $1 and status in ('queued','initiated','ringing','in_progress') and created_at < now() - interval '2 hours' returning id`,
        [actor.orgId],
      );
      for (const s of stale.rows) await this.applyStatus(tx, s.id, 'failed', { source: 'system', payload: { reason: 'stale' } });
      const active = (await tx.query<{ n: number }>(`select count(*)::int n from public.calls where organization_id = $1 and status in ('queued','initiated','ringing','in_progress')`, [actor.orgId])).rows[0]!.n;
      if (active >= this.d.config.voice.maxActiveCallsPerOrg) throw fail(429, 'TOO_MANY_ACTIVE_CALLS', { max: this.d.config.voice.maxActiveCallsPerOrg });

      // Full pre-communication check at the moment of dialing (logged).
      const guard = await checkVoiceCommunication(tx, this.d.config, {
        orgId: actor.orgId,
        contactId: lead.contact_id,
        toNumber: lead.phone,
        actorUserId: actor.userId,
        providerAccountId: acc.id,
        action: opts.mode === 'manual' ? 'manual_call' : opts.mode === 'campaign' ? 'campaign_call' : 'workflow_call',
        requireConsentRecord: opts.mode !== 'manual',
        countryCode: opts.countryCode,
        window: opts.window,
        extraFeature: opts.extraFeature,
        context: { leadId: lead.id, campaignId: opts.campaignId ?? null },
      });
      if (!guard.allowed) throw fail(409, 'COMMUNICATION_BLOCKED', { reasons: guard.reasons, checks: guard.checks });
      let consentId = guard.consentRecordId;
      if (!consentId) {
        // Manual calls: the user's explicit confirmation becomes the consent evidence.
        consentId = (
          await tx.query<{ id: string }>(
            `insert into public.consent_records (organization_id, contact_id, channel, purpose, source, evidence, captured_by)
             values ($1, $2, 'voice', 'AI sales/service call', 'manual_attestation', $3, $4) returning id`,
            [actor.orgId, lead.contact_id, `Team member confirmed the contact agreed to be called (before call on ${new Date().toISOString()}).`, actor.userId],
          )
        ).rows[0]!.id;
      }
      const call = (
        await tx.query<Row>(
          `insert into public.calls (organization_id, direction, lead_id, contact_id, agent_id, agent_version_id, provider_account_id, provider, environment,
                                     from_number, to_number, consent_reference, consent_details, agent_config, initiated_by, campaign_id)
           values ($1, 'outbound', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15) returning *`,
          [
            actor.orgId, lead.id, lead.contact_id, agent.id, agent.version_id, acc.id, acc.provider, acc.environment, num.e164, lead.phone,
            guard.consentRecordId ? 'consent_record' : 'manual_attestation',
            JSON.stringify({ consentRecordId: consentId, mode: opts.mode, confirmedBy: actor.userId, checkedAt: new Date().toISOString() }),
            JSON.stringify(config), actor.userId, opts.campaignId ?? null,
          ],
        )
      ).rows[0]!;
      await addEvent(tx, call, 'user', 'call.requested', 'queued', { to: lead.phone, from: num.e164 });
      if (acc.provider === 'mock') {
        // Simulator: the call "connects" immediately; the person being called is played by the user.
        for (const s of ['initiated', 'ringing', 'in_progress'] as CallStatus[]) await this.applyStatus(tx, call.id, s, { source: 'simulator' });
        await this.openConversation(tx, call.id);
        return { call, acc, creds: null };
      }
      return { call, acc, creds: await readCredentials(tx, this.d.config.credentialsKeyring, actor.orgId, acc.id) };
    });

    if (prepared.acc.provider === 'twilio') {
      const u = this.urls(prepared.call.id);
      const res = await createTwilioCall(
        this.d.fetch,
        { accountSid: prepared.acc.config.accountSid, authToken: prepared.creds!.authToken! },
        { to: prepared.call.to_number, from: prepared.call.from_number, answerUrl: u.answer, statusUrl: u.status, record: config.disclosures.recordingEnabled, recordingUrl: u.recording },
      );
      await this.tx(actor.meta, actor.userId, async (tx) => {
        if (res.ok) {
          await tx.query(`update public.calls set provider_call_id = $2 where id = $1`, [prepared.call.id, res.sid]);
          await addEvent(tx, prepared.call, 'provider', 'call.accepted_by_provider', res.status, { callSid: res.sid });
        } else {
          await tx.query(`update public.calls set failure_reason = $2 where id = $1`, [prepared.call.id, res.message]);
          await this.applyStatus(tx, prepared.call.id, 'failed', { source: 'provider', payload: { httpStatus: res.status, message: res.message } });
        }
      });
      if (!res.ok) this.d.logger.warn({ callId: prepared.call.id, status: res.status }, 'Twilio refused the call');
    }
    if (prepared.acc.provider === 'exotel') {
      const c = prepared.acc.config as Record<string, string>;
      const creds = { accountSid: c.accountSid!, region: c.region, apiKey: prepared.creds!.apiKey!, apiToken: prepared.creds!.apiToken! };
      const statusUrl = `${this.d.config.voice.publicApiUrl}/api/v1/webhooks/voice/exotel/calls/${prepared.call.id}/status/${exotelCallbackToken(creds.apiToken, prepared.call.id)}`;
      const res = await createExotelCall(this.d.fetch, creds, {
        to: prepared.call.to_number,
        callerId: prepared.call.from_number,
        appId: c.appId!,
        statusUrl,
        record: config.disclosures.recordingEnabled,
        callId: prepared.call.id,
      });
      await this.tx(actor.meta, actor.userId, async (tx) => {
        if (res.ok) {
          await tx.query(`update public.calls set provider_call_id = $2 where id = $1`, [prepared.call.id, res.sid]);
          await addEvent(tx, prepared.call, 'provider', 'call.accepted_by_provider', res.status, { callSid: res.sid });
        } else {
          await tx.query(`update public.calls set failure_reason = $2 where id = $1`, [prepared.call.id, res.message]);
          await this.applyStatus(tx, prepared.call.id, 'failed', { source: 'provider', payload: { httpStatus: res.status, message: res.message } });
        }
      });
      if (!res.ok) this.d.logger.warn({ callId: prepared.call.id, status: res.status }, 'Exotel refused the call');
    }
    return prepared.call.id;
  }

  /** Moves a call forward (never backward), stamping times; terminal states run post-processing once. */
  async applyStatus(tx: Queryable, callId: string, status: CallStatus, opts: { source: string; durationSeconds?: number; payload?: Record<string, unknown>; dedupeKey?: string }) {
    const call = (await tx.query<Row>(`select * from public.calls where id = $1 for update`, [callId])).rows[0];
    if (!call) return;
    const fresh = await addEvent(tx, call, opts.source, `status.${status}`, status, opts.payload ?? {}, opts.dedupeKey);
    if (!fresh) return; // duplicate webhook
    if (TERMINAL_CALL_STATUSES.includes(call.status) || RANK[status] <= RANK[call.status as CallStatus]) return;
    const now = new Date();
    const answeredAt = call.answered_at ? new Date(call.answered_at) : status === 'in_progress' ? now : null;
    const duration =
      TERMINAL_CALL_STATUSES.includes(status) ? (opts.durationSeconds ?? (answeredAt ? Math.max(0, Math.round((now.getTime() - answeredAt.getTime()) / 1000)) : 0)) : null;
    await tx.query(
      `update public.calls set status = $2,
              started_at = coalesce(started_at, case when $2 in ('initiated','ringing','in_progress') then now() end),
              answered_at = coalesce(answered_at, $3),
              ended_at = case when $4 then now() else ended_at end,
              duration_seconds = coalesce($5, duration_seconds)
        where id = $1`,
      [callId, status, answeredAt, TERMINAL_CALL_STATUSES.includes(status), duration],
    );
    if (TERMINAL_CALL_STATUSES.includes(status)) await this.postProcess(tx, callId);
  }

  /** Greets the callee (first agent turn). Idempotent. */
  async openConversation(tx: Queryable, callId: string): Promise<TranscriptTurn[]> {
    const call = (await tx.query<Row>(`select * from public.calls where id = $1 for update`, [callId])).rows[0]!;
    if ((call.transcript ?? []).length) return (call.transcript as TranscriptTurn[]).filter((t) => t.role === 'agent').slice(-2);
    const { turns, state } = startConversation(parseAgentConfig(call.agent_config));
    await tx.query(`update public.calls set transcript = $2::jsonb, engine_state = $3::jsonb where id = $1`, [callId, JSON.stringify(turns), JSON.stringify(state)]);
    return turns;
  }

  /** Feeds what the callee said (or silence) to the agent. Returns the agent's new lines and whether the conversation ended. */
  async takeTurn(tx: Queryable, callId: string, speech: string): Promise<{ lines: string[]; ended: boolean; transferTo: string | null }> {
    const call = (await tx.query<Row>(`select * from public.calls where id = $1 for update`, [callId])).rows[0]!;
    const config = parseAgentConfig(call.agent_config);
    let state = call.engine_state as EngineState;
    if (!state || !('pending' in state)) {
      await this.openConversation(tx, callId);
      return this.takeTurn(tx, callId, speech);
    }
    const transcript = [...(call.transcript as TranscriptTurn[])];
    const now = new Date().toISOString();
    let turns: TranscriptTurn[];
    if (!speech.trim()) {
      const silent = call.silent_turns + 1;
      await tx.query(`update public.calls set silent_turns = $2 where id = $1`, [callId, silent]);
      if (silent >= 2) {
        state = { ...state, ended: true, endedReason: 'completed', pending: null };
        turns = [{ role: 'agent', text: "I can't hear you, so I'll end the call now. We'll try you again later. Goodbye!", at: now, basis: 'silence' }];
      } else {
        const last = [...transcript].reverse().find((t) => t.role === 'agent');
        turns = [{ role: 'agent', text: `Sorry, I didn't catch that. ${last?.text ?? ''}`.trim(), at: now, basis: 'silence:reprompt' }];
      }
    } else {
      const docs = (await tx.query<{ title: string; content: string }>(`select title, content from public.agent_knowledge_documents where agent_id = $1 and archived_at is null`, [call.agent_id])).rows;
      const r = replyTo(config, buildKnowledge(config, docs), state, speech, now);
      transcript.push({ role: 'caller', text: speech, at: now });
      state = r.state;
      turns = r.turns;
    }
    transcript.push(...turns);
    await tx.query(`update public.calls set transcript = $2::jsonb, engine_state = $3::jsonb where id = $1`, [callId, JSON.stringify(transcript), JSON.stringify(state)]);
    const lines = turns.filter((t) => t.role === 'agent').map((t) => t.text);
    const transferTo = state.ended && state.endedReason === 'handoff' && config.handoff.enabled ? config.handoff.transferNumber : null;
    return { lines, ended: state.ended, transferTo };
  }

  /** Once per call: extraction → summary/disposition → CRM lead, note, activity, opt-out, usage. */
  private async postProcess(tx: Queryable, callId: string) {
    const call = (await tx.query<Row>(`select * from public.calls where id = $1 for update`, [callId])).rows[0]!;
    if (call.post_processed_at) return;
    const config = parseAgentConfig(call.agent_config);
    const answered = !!call.answered_at && call.status === 'completed';
    const hasTalk = (call.transcript ?? []).some((t: TranscriptTurn) => t.role === 'caller');
    const extraction: ConversationExtraction | null = answered && call.engine_state?.pending !== undefined ? buildExtraction(config, call.engine_state as EngineState) : null;
    const disposition: CallDisposition =
      call.status !== 'completed'
        ? (call.status as CallDisposition)
        : !extraction || !hasTalk
          ? 'completed'
          : extraction.intent === 'do_not_contact'
            ? 'do_not_contact'
            : extraction.intent === 'not_interested'
              ? 'not_interested'
              : extraction.handoffRequested
                ? 'handoff'
                : extraction.nextAction === 'schedule_callback'
                  ? 'callback'
                  : extraction.intent === 'interested'
                    ? 'interested'
                    : extraction.intent === 'information_request'
                      ? 'information_request'
                      : 'completed';
    const label = call.environment === 'mock' ? 'SIMULATED call' : `${call.direction === 'inbound' ? 'Inbound' : 'Outbound'} AI call (${call.environment})`;
    const summary = extraction && hasTalk ? extraction.summary : `Call ${call.status.replace('_', ' ')}${call.duration_seconds ? ` after ${call.duration_seconds}s` : ''}.`;
    await tx.query(`update public.calls set extraction = $2::jsonb, disposition = $3, summary = $4, post_processed_at = now() where id = $1`, [
      callId,
      extraction ? JSON.stringify(extraction) : null,
      disposition,
      summary,
    ]);

    if (call.lead_id) {
      const live = (await tx.query(`select 1 from public.leads where id = $1 and deleted_at is null`, [call.lead_id])).rows[0];
      if (live) {
        const patch: Record<string, unknown> = extraction && hasTalk ? { ...extractionToLeadPatch(extraction) } : {};
        if (call.status === 'no_answer') patch.lastCallOutcome = 'no_answer';
        if (call.status === 'busy') patch.lastCallOutcome = 'busy';
        if (Object.keys(patch).length) await updateLead(tx, call.organization_id, call.lead_id, patch);
        if (extraction && hasTalk) {
          await tx.query(`insert into public.lead_notes (organization_id, lead_id, body) values ($1, $2, $3)`, [
            call.organization_id,
            call.lead_id,
            `[${label}] ${summary}\nNext action: ${extraction.nextAction.replace(/_/g, ' ')} · Temperature: ${extraction.leadTemperature}`,
          ]);
        }
        await tx.query(
          `insert into public.activities (organization_id, lead_id, contact_id, actor_user_id, activity_type, metadata) values ($1, $2, $3, $4, $5, $6::jsonb)`,
          [call.organization_id, call.lead_id, call.contact_id, call.initiated_by, `call.${call.status === 'completed' ? 'completed' : 'not_connected'}`, JSON.stringify({ call_id: callId, status: call.status, disposition, environment: call.environment, duration_seconds: call.duration_seconds })],
        );
      }
    }
    // A real caller's opt-out is honoured immediately (never from simulations).
    if (disposition === 'do_not_contact' && call.environment !== 'mock' && call.contact_id) {
      await tx.query(`update public.contacts set do_not_contact = true, do_not_contact_reason = $2 where id = $1`, [call.contact_id, `Asked not to be contacted during call ${callId}`]);
    }
    if (call.duration_seconds && call.provider_account_id) {
      await tx.query(
        `insert into public.provider_usage (organization_id, provider_account_id, call_id, metric, quantity, environment) values ($1, $2, $3, 'voice_seconds', $4, $5)
         on conflict (call_id, metric) where call_id is not null do nothing`,
        [call.organization_id, call.provider_account_id, callId, call.duration_seconds, call.environment],
      );
    }
    await addEvent(tx, call, 'system', 'call.post_processed', null, { disposition });
    if (call.campaign_id && call.lead_id) await this.onCampaignCallEnded(tx, call.campaign_id, call.lead_id, callId, call.status);
  }

  /** Campaign bookkeeping when one of its calls ends: done, retry later, or give up. */
  private async onCampaignCallEnded(tx: Queryable, campaignId: string, leadId: string, callId: string, status: CallStatus) {
    const c = (await tx.query<Row>(`select * from public.campaigns where id = $1`, [campaignId])).rows[0];
    const cl = (await tx.query<Row>(`select * from public.campaign_leads where campaign_id = $1 and lead_id = $2 for update`, [campaignId, leadId])).rows[0];
    if (!c || !cl) return;
    const retryable = (c.retry_on as string[]).includes(status) && cl.attempts < c.max_attempts && !['stopped', 'completed'].includes(c.status);
    const next = status === 'completed' ? 'completed' : retryable ? 'retry_wait' : 'failed';
    await tx.query(
      `update public.campaign_leads set status = $2, last_outcome = $3, last_call_id = $5,
              next_attempt_at = case when $2 = 'retry_wait' then now() + make_interval(mins => $4) else null end
        where id = $1 and status = 'in_progress'`,
      [cl.id, next, status, c.retry_delay_minutes, callId],
    );
  }
}
