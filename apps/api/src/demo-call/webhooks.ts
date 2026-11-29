/**
 * Twilio webhooks for landing-page demo calls (form-encoded). Every request must
 * carry a valid X-Twilio-Signature made with VoxLead's demo account token.
 */
import { withServiceContext } from '@voxlead/database';
import express, { type Request, type Response } from 'express';
import type { AppDeps } from '../types.js';
import { mapTwilioStatus, validTwilioSignature } from '../voice/twilio.js';
import { demoTwiml } from './service.js';

type Row = Record<string, any>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hangup = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';

export function createDemoCallWebhookRouter(deps: AppDeps): express.Router {
  const router = express.Router();
  router.use(express.urlencoded({ extended: false, limit: '64kb' }));
  const params = (req: Request) => Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
  const signed = (req: Request) => {
    const t = deps.config.demoCall.twilio;
    const base = deps.config.voice.publicApiUrl;
    return !!t && !!base && validTwilioSignature(t.authToken, `${base}${req.originalUrl}`, params(req), req.get('x-twilio-signature'));
  };
  const xml = (res: Response, body: string) => res.status(200).type('text/xml').send(body);
  const refuse = (req: Request, res: Response) => {
    deps.logger.warn(
      { path: req.path, hasSignature: !!req.get('x-twilio-signature'), publicApiUrl: deps.config.voice.publicApiUrl ?? null },
      'Demo-call webhook refused: Twilio signature did not match. Save the account’s PRIMARY Auth Token in Platform settings (Twilio signs with the primary token), and make sure the Public API URL is the address Twilio calls.',
    );
    return res.status(403).type('text/plain').send('Invalid signature');
  };
  const load = async (req: Request) => {
    const id = String(req.params.id ?? '');
    if (!UUID_RE.test(id)) return undefined;
    return withServiceContext(deps.db, { requestId: req.requestId }, async (tx) => (await tx.query<Row>(`select * from public.demo_call_requests where id = $1 and mode = 'live'`, [id])).rows[0]);
  };

  // What the agent says next (step 0 = answer).
  router.post('/:id/twiml', async (req, res, next) => {
    try {
      if (!signed(req)) return refuse(req, res);
      const r = await load(req);
      if (!r || !['calling', 'in_progress'].includes(r.status)) return xml(res, hangup);
      const step = Math.max(0, Math.min(3, Number.parseInt(String(req.query.step ?? '0'), 10) || 0));
      // Progress from the conversation itself (trial accounts may not send status callbacks).
      const progress = step >= 3 ? 'completed' : r.status === 'calling' ? 'in_progress' : null;
      if (progress) {
        await withServiceContext(deps.db, { requestId: req.requestId }, (tx) =>
          tx.query(`update public.demo_call_requests set status = $2, completed_at = case when $2 = 'completed' then now() else completed_at end where id = $1 and status in ('calling', 'in_progress')`, [r.id, progress]),
        );
      }
      const nextUrl = `${deps.config.voice.publicApiUrl}/api/v1/webhooks/demo-call/${r.id}/twiml?step=${step + 1}`;
      return xml(res, demoTwiml(r.language, r.name ?? '', step, nextUrl));
    } catch (e) {
      next(e);
    }
  });

  // Call progress from Twilio.
  router.post('/:id/status', async (req, res, next) => {
    try {
      if (!signed(req)) return refuse(req, res);
      const p = params(req);
      const s = mapTwilioStatus(p.CallStatus);
      const r = await load(req);
      if (!r || !s || r.provider_call_sid !== p.CallSid) return res.status(204).end();
      const status = s === 'in_progress' ? 'in_progress' : s === 'completed' ? 'completed' : ['busy', 'no_answer', 'failed', 'canceled'].includes(s) ? 'failed' : null;
      if (status && !['completed', 'failed'].includes(r.status)) {
        await withServiceContext(deps.db, { requestId: req.requestId }, (tx) =>
          tx.query(
            `update public.demo_call_requests set status = $2, error = $3, completed_at = case when $2 in ('completed', 'failed') then now() else completed_at end where id = $1`,
            [r.id, status, status === 'failed' ? `Call ${s.replace('_', ' ')}` : null],
          ),
        );
      }
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  });

  return router;
}
