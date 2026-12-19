/**
 * Exotel call status callbacks. Exotel does not sign requests, so each call's
 * callback URL carries a token derived from the customer's own API token
 * (see exotel.ts); requests without a valid token get 403. JSON or form bodies.
 */
import express, { type Request } from 'express';
import { readCredentials } from '../integrations/credentials.js';
import type { AppDeps } from '../types.js';
import type { VoiceService } from './service.js';
import { mapExotelStatus, validExotelToken } from './exotel.js';

type Row = Record<string, any>;

export function createExotelVoiceRouter(deps: AppDeps, voice: VoiceService): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }), express.urlencoded({ extended: false, limit: '64kb' }));
  const meta = (req: Request) => ({ requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') });

  router.post('/calls/:callId/status/:token', async (req, res, next) => {
    try {
      const ok = await voice.tx(meta(req), undefined, async (tx) => {
        const callId = String(req.params.callId);
        if (!/^[0-9a-f-]{36}$/i.test(callId)) return false;
        const call = (await tx.query<Row>(`select * from public.calls where id = $1 and provider = 'exotel'`, [callId])).rows[0];
        if (!call) return false;
        const creds = await readCredentials(tx, deps.config.credentialsKeyring, call.organization_id, call.provider_account_id).catch(() => ({}) as Record<string, string>);
        if (!creds.apiToken || !validExotelToken(creds.apiToken, call.id, String(req.params.token))) return false;
        const b = (req.body ?? {}) as Record<string, any>;
        const sid = String(b.CallSid ?? '');
        if (call.provider_call_id && sid && sid !== call.provider_call_id) return false;
        const event = String(b.EventType ?? 'terminal').toLowerCase();
        const status = event === 'answered' ? 'in_progress' : mapExotelStatus(String(b.Status ?? ''));
        if (status) {
          const duration = b.ConversationDuration !== undefined && b.ConversationDuration !== null ? Number(b.ConversationDuration) : undefined;
          await voice.applyStatus(tx, call.id, status, {
            source: 'provider',
            durationSeconds: Number.isFinite(duration) ? duration : undefined,
            payload: { EventType: event, Status: b.Status ?? null, ConversationDuration: b.ConversationDuration ?? null },
            dedupeKey: `exotel:${event}:${b.Status ?? ''}`,
          });
        }
        if (typeof b.RecordingUrl === 'string' && /^https:\/\//.test(b.RecordingUrl)) {
          // Reference only; the recording stays in the customer's Exotel account.
          await tx.query(`update public.calls set recording_ref = $2 where id = $1`, [call.id, b.RecordingUrl.slice(0, 500)]);
        }
        return true;
      });
      return ok ? res.status(204).end() : res.status(403).type('text/plain').send('Invalid callback');
    } catch (e) {
      next(e);
    }
  });

  return router;
}
