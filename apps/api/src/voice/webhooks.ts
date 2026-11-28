/**
 * Twilio voice webhooks (form-encoded). Every request is authenticated by
 * X-Twilio-Signature computed with the CUSTOMER's own auth token for the
 * provider account involved; unsigned or mis-signed requests get 403.
 */
import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import type { Queryable } from '@voxlead/database';
import { readCredentials } from '../integrations/credentials.js';
import type { AppDeps } from '../types.js';
import { parseAgentConfig, type VoiceService } from './service.js';
import { mapTwilioStatus, twimlFinish, twimlListen, validTwilioSignature } from './twilio.js';

type Row = Record<string, any>;

function voiceFor(configVoiceId: string | undefined): 'man' | 'woman' {
  return configVoiceId === 'mock-male-calm' ? 'man' : 'woman';
}

const sendXml = (res: Response, xml: string) => res.status(200).type('text/xml').send(xml);
const refuse = (res: Response) => res.status(403).type('text/plain').send('Invalid signature');

export function createTwilioVoiceRouter(deps: AppDeps, voice: VoiceService): express.Router {
  const router = express.Router();
  router.use(express.urlencoded({ extended: false, limit: '64kb' }));

  const meta = (req: Request) => ({ requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') });
  const params = (req: Request) => Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));

  /** Verifies the signature with the provider account's own token. */
  async function verified(tx: Queryable, req: Request, orgId: string, accountId: string): Promise<boolean> {
    const base = deps.config.voice.publicApiUrl;
    if (!base) return false;
    const creds = await readCredentials(tx, deps.config.credentialsKeyring, orgId, accountId).catch(() => ({}) as Record<string, string>);
    if (!creds.authToken) return false;
    return validTwilioSignature(creds.authToken, `${base}${req.originalUrl}`, params(req), req.get('x-twilio-signature'));
  }

  async function loadCall(tx: Queryable, where: string, value: string) {
    return (await tx.query<Row>(`select * from public.calls where provider = 'twilio' and ${where} = $1`, [value])).rows[0];
  }

  // Answer: the callee picked up → greeting + first question.
  router.post('/calls/:callId/answer', async (req, res, next) => {
    try {
      const xml = await voice.tx(meta(req), undefined, async (tx) => {
        const call = await loadCall(tx, 'id', String(req.params.callId));
        if (!call || !(await verified(tx, req, call.organization_id, call.provider_account_id))) return null;
        const cfg = parseAgentConfig(call.agent_config);
        const turns = await voice.openConversation(tx, call.id);
        return twimlListen(turns.filter((t) => t.role === 'agent').map((t) => t.text), { gatherUrl: `${deps.config.voice.publicApiUrl}/api/v1/webhooks/voice/twilio/calls/${call.id}/gather`, language: cfg.language, voice: voiceFor(cfg.voice.voiceId) });
      });
      return xml ? sendXml(res, xml) : refuse(res);
    } catch (e) {
      next(e);
    }
  });

  // Gather: what the callee said (SpeechResult; empty on silence).
  router.post('/calls/:callId/gather', async (req, res, next) => {
    try {
      const xml = await voice.tx(meta(req), undefined, async (tx) => {
        const call = await loadCall(tx, 'id', String(req.params.callId));
        if (!call || !(await verified(tx, req, call.organization_id, call.provider_account_id))) return null;
        const cfg = parseAgentConfig(call.agent_config);
        const v = voiceFor(cfg.voice.voiceId);
        const turn = await voice.takeTurn(tx, call.id, String(req.body?.SpeechResult ?? ''));
        return turn.ended
          ? twimlFinish(turn.lines, v, turn.transferTo)
          : twimlListen(turn.lines, { gatherUrl: `${deps.config.voice.publicApiUrl}/api/v1/webhooks/voice/twilio/calls/${call.id}/gather`, language: cfg.language, voice: v });
      });
      return xml ? sendXml(res, xml) : refuse(res);
    } catch (e) {
      next(e);
    }
  });

  // Status callbacks (outbound calls, and inbound numbers configured to send them).
  router.post('/status', async (req, res, next) => {
    try {
      const ok = await voice.tx(meta(req), undefined, async (tx) => {
        const call = await loadCall(tx, 'provider_call_id', String(req.body?.CallSid ?? ''));
        if (!call || !(await verified(tx, req, call.organization_id, call.provider_account_id))) return false;
        const status = mapTwilioStatus(String(req.body?.CallStatus ?? ''));
        if (status) {
          const duration = req.body?.CallDuration !== undefined ? Number(req.body.CallDuration) : undefined;
          await voice.applyStatus(tx, call.id, status, {
            source: 'provider',
            durationSeconds: Number.isFinite(duration) ? duration : undefined,
            payload: { CallStatus: req.body.CallStatus, CallDuration: req.body.CallDuration ?? null, Direction: req.body.Direction ?? null },
            dedupeKey: `twilio:${req.body.CallStatus}`,
          });
        }
        return true;
      });
      return ok ? res.status(204).end() : refuse(res);
    } catch (e) {
      next(e);
    }
  });

  router.post('/recording', async (req, res, next) => {
    try {
      const ok = await voice.tx(meta(req), undefined, async (tx) => {
        const call = await loadCall(tx, 'provider_call_id', String(req.body?.CallSid ?? ''));
        if (!call || !(await verified(tx, req, call.organization_id, call.provider_account_id))) return false;
        // Store the reference only; the recording stays in the customer's Twilio account.
        await tx.query(`update public.calls set recording_ref = $2 where id = $1`, [call.id, String(req.body?.RecordingSid ?? '').slice(0, 100) || null]);
        await tx.query(`insert into public.call_events (organization_id, call_id, source, event_type, payload) values ($1, $2, 'provider', 'recording.available', $3::jsonb)`, [
          call.organization_id,
          call.id,
          JSON.stringify({ RecordingSid: req.body?.RecordingSid ?? null, RecordingDuration: req.body?.RecordingDuration ?? null }),
        ]);
        return true;
      });
      return ok ? res.status(204).end() : refuse(res);
    } catch (e) {
      next(e);
    }
  });

  // Inbound: a call to one of the customer's numbers (VoiceUrl set by the customer in Twilio).
  router.post('/numbers/:numberId/voice', async (req, res, next) => {
    try {
      const xml = await voice.tx(meta(req), undefined, async (tx) => {
        const num = (
          await tx.query<Row>(
            `select n.*, a.organization_id as org_id, a.status as account_status, a.environment, a.provider
               from public.phone_numbers n join public.provider_accounts a on a.id = n.provider_account_id
              where n.id = $1 and n.status = 'active'`,
            [String(req.params.numberId)],
          )
        ).rows[0];
        if (!num || num.provider !== 'twilio' || !(await verified(tx, req, num.org_id, num.provider_account_id))) return null;
        const agent = num.inbound_agent_id
          ? (await tx.query<Row>(`select a.id, a.current_version_id, v.config from public.agents a join public.agent_versions v on v.id = a.current_version_id where a.id = $1 and a.status = 'published'`, [num.inbound_agent_id])).rows[0]
          : undefined;
        if (!agent || num.account_status !== 'connected') return twimlFinish(['Sorry, this line is not available right now. Please try again later.'], 'woman');
        const callSid = String(req.body?.CallSid ?? randomUUID());
        const existing = await loadCall(tx, 'provider_call_id', callSid);
        const cfg = parseAgentConfig(agent.config);
        const gatherUrl = (id: string) => `${deps.config.voice.publicApiUrl}/api/v1/webhooks/voice/twilio/calls/${id}/gather`;
        if (existing) {
          const turns = await voice.openConversation(tx, existing.id);
          return twimlListen(turns.map((t) => t.text), { gatherUrl: gatherUrl(existing.id), language: cfg.language, voice: voiceFor(cfg.voice.voiceId) });
        }
        const from = /^\+[1-9]\d{6,14}$/.test(String(req.body?.From ?? '')) ? String(req.body.From) : null;
        // Find or create the caller as a contact + lead (source: inbound call).
        let contactId: string | null = null;
        let leadId: string | null = null;
        if (from) {
          contactId = (await tx.query<{ id: string }>(`select id from public.contacts where organization_id = $1 and phone = $2 and deleted_at is null`, [num.org_id, from])).rows[0]?.id ?? null;
          contactId ??= (await tx.query<{ id: string }>(`insert into public.contacts (organization_id, phone) values ($1, $2) returning id`, [num.org_id, from])).rows[0]!.id;
          leadId = (await tx.query<{ id: string }>(`select id from public.leads where contact_id = $1 and deleted_at is null order by created_at desc limit 1`, [contactId])).rows[0]?.id ?? null;
          leadId ??= (
            await tx.query<{ id: string }>(
              `insert into public.leads (organization_id, contact_id, stage_id, source_id, title)
               values ($1, $2, (select id from public.lead_stages where organization_id = $1 and is_default and archived_at is null limit 1),
                       (select id from public.lead_sources where organization_id = $1 and key = 'inbound_call'), 'Inbound call') returning id`,
              [num.org_id, contactId],
            )
          ).rows[0]!.id;
        }
        const call = (
          await tx.query<Row>(
            `insert into public.calls (organization_id, direction, lead_id, contact_id, agent_id, agent_version_id, provider_account_id, provider, environment,
                                       provider_call_id, from_number, to_number, consent_reference, consent_details, agent_config)
             values ($1, 'inbound', $2, $3, $4, $5, $6, 'twilio', $7, $8, $9, $10, 'inbound_call', '{"note":"Caller initiated the call"}'::jsonb, $11::jsonb) returning id`,
            [num.org_id, leadId, contactId, agent.id, agent.current_version_id, num.provider_account_id, num.environment, callSid, from, num.e164, JSON.stringify(cfg)],
          )
        ).rows[0]!;
        await voice.applyStatus(tx, call.id, 'in_progress', { source: 'provider', payload: { CallStatus: req.body?.CallStatus ?? 'ringing', Direction: 'inbound' } });
        const turns = await voice.openConversation(tx, call.id);
        return twimlListen(turns.map((t) => t.text), { gatherUrl: gatherUrl(call.id), language: cfg.language, voice: voiceFor(cfg.voice.voiceId) });
      });
      return xml ? sendXml(res, xml) : refuse(res);
    } catch (e) {
      next(e);
    }
  });

  return router;
}
