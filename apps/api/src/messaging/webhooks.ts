/**
 * Inbound provider webhooks for messaging and lead forms. Every request is
 * authenticated with the CUSTOMER's own secret for the provider account in the URL:
 *  - Meta (WhatsApp Cloud API + lead ads): GET verification compares hub.verify_token;
 *    POST requires X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(appSecret, raw body).
 *  - Google Ads lead forms: body.google_key must equal the configured webhook key.
 *  - Twilio SMS: X-Twilio-Signature with the account's auth token.
 * Unsigned or mis-signed requests get 403 and change nothing.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { withServiceContext, type Queryable } from '@voxlead/database';
import express, { type Request, type Response } from 'express';
import type { MessageStatus } from '@voxlead/shared-types';
import { readCredentials } from '../integrations/credentials.js';
import type { AppDeps } from '../types.js';
import { validTwilioSignature } from '../voice/twilio.js';
import { fetchMetaLead, ingestFormLead, mapGoogleFields, mapMetaFields, recordFailedSubmission } from './lead-forms.js';
import { applyMessageStatus, hashToken, optOut, recordInbound } from './service.js';

type Row = Record<string, any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function metaSignature(appSecret: string, raw: Buffer): string {
  return `sha256=${createHmac('sha256', appSecret).update(raw).digest('hex')}`;
}

const WA_STATUS: Record<string, MessageStatus> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed' };
const TWILIO_SMS_STATUS: Record<string, MessageStatus> = { sent: 'sent', delivered: 'delivered', read: 'read', undelivered: 'failed', failed: 'failed' };

/** Text shown for a WhatsApp message (non-text types are summarised). */
function whatsappText(m: Row): string {
  if (m.type === 'text') return String(m.text?.body ?? '');
  if (m.type === 'button') return String(m.button?.text ?? '');
  if (m.type === 'interactive') return String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '[interactive]');
  return `[${String(m.type ?? 'message')}]`;
}

export function createMessagingWebhookRouter(deps: AppDeps): express.Router {
  const router = express.Router();
  const meta = (req: Request) => ({ requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') });
  const fetchImpl = () => deps.providerFetch ?? fetch;

  async function account(tx: Queryable, id: string, providers: string[]): Promise<{ acc: Row; creds: Record<string, string> } | null> {
    if (!UUID.test(id)) return null;
    const acc = (await tx.query<Row>(`select * from public.provider_accounts where id = $1 and status <> 'disconnected'`, [id])).rows[0];
    if (!acc || !providers.includes(acc.provider)) return null;
    const creds = await readCredentials(tx, deps.config.credentialsKeyring, acc.organization_id, acc.id).catch(() => ({}) as Record<string, string>);
    return { acc, creds };
  }

  // ------------------------------------------------------------ Meta (WhatsApp + lead ads)
  router.get('/meta/:accountId', async (req, res, next) => {
    try {
      const ok = await withServiceContext(deps.db, meta(req), async (tx) => {
        const a = await account(tx, String(req.params.accountId), ['whatsapp_cloud', 'meta_lead_ads']);
        const token = String(req.query['hub.verify_token'] ?? '');
        return !!a?.creds.verifyToken && req.query['hub.mode'] === 'subscribe' && safeEqual(token, a.creds.verifyToken);
      });
      if (!ok) return res.status(403).type('text/plain').send('Forbidden');
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    } catch (e) {
      next(e);
    }
  });

  router.post('/meta/:accountId', express.raw({ type: () => true, limit: '1mb' }), async (req, res, next) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const verified = await withServiceContext(deps.db, meta(req), async (tx) => {
        const a = await account(tx, String(req.params.accountId), ['whatsapp_cloud', 'meta_lead_ads']);
        if (!a?.creds.appSecret || !safeEqual(metaSignature(a.creds.appSecret, raw), String(req.get('x-hub-signature-256') ?? ''))) return null;
        return a;
      });
      if (!verified) return res.status(403).type('text/plain').send('Invalid signature');
      let payload: Row;
      try {
        payload = JSON.parse(raw.toString('utf8'));
      } catch {
        return res.status(400).type('text/plain').send('Invalid JSON');
      }
      const { acc, creds } = verified;
      const changes: Row[] = (payload.entry ?? []).flatMap((e: Row) => (Array.isArray(e.changes) ? e.changes : []));

      if (acc.provider === 'whatsapp_cloud') {
        await withServiceContext(deps.db, meta(req), async (tx) => {
          for (const ch of changes) {
            if (ch.field !== 'messages') continue;
            const v = ch.value ?? {};
            // Only messages for THIS account's number.
            if (v.metadata?.phone_number_id && String(v.metadata.phone_number_id) !== String(acc.config?.phoneNumberId)) continue;
            const names = new Map<string, string>((v.contacts ?? []).map((c: Row) => [String(c.wa_id), String(c.profile?.name ?? '')]));
            for (const m of v.messages ?? []) {
              if (!m.id || !/^\d{7,15}$/.test(String(m.from ?? ''))) continue;
              await recordInbound(tx, { orgId: acc.organization_id, accountId: acc.id, channel: 'whatsapp', from: `+${m.from}`, to: v.metadata?.display_phone_number ?? null, text: whatsappText(m), providerMessageId: String(m.id), profileName: names.get(String(m.from)) ?? null });
            }
            for (const s of v.statuses ?? []) {
              const status = WA_STATUS[String(s.status)];
              if (status && s.id) await applyMessageStatus(tx, acc.id, String(s.id), status, s.errors?.[0]?.title ?? s.errors?.[0]?.message ?? null);
            }
          }
        });
      } else {
        // Lead ads: fetch each lead's answers with the Page token, outside a transaction.
        for (const ch of changes) {
          if (ch.field !== 'leadgen') continue;
          const v = ch.value ?? {};
          if (!v.leadgen_id || (v.page_id && String(v.page_id) !== String(acc.config?.pageId))) continue;
          const base = { orgId: acc.organization_id, accountId: acc.id, provider: 'meta_lead_ads' as const, externalId: String(v.leadgen_id), formId: v.form_id ? String(v.form_id) : null, campaignRef: v.ad_id ? String(v.ad_id) : null, isTest: false };
          const lead = await fetchMetaLead(fetchImpl(), creds.pageAccessToken ?? '', base.externalId);
          await withServiceContext(deps.db, meta(req), async (tx) => {
            if (!lead.ok) return recordFailedSubmission(tx, base, lead.message);
            await ingestFormLead(tx, { ...base, ...mapMetaFields(lead.fieldData) });
          });
        }
      }
      return res.status(200).json({ received: true });
    } catch (e) {
      next(e);
    }
  });

  // ------------------------------------------------------------ Google Ads lead forms
  router.post('/google-leads/:accountId', express.json({ limit: '256kb' }), async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Row;
      const result = await withServiceContext(deps.db, meta(req), async (tx) => {
        const a = await account(tx, String(req.params.accountId), ['google_ads_leads']);
        if (!a?.creds.webhookKey || !safeEqual(String(body.google_key ?? ''), a.creds.webhookKey)) return null;
        if (!body.lead_id) return 'invalid';
        return ingestFormLead(tx, {
          orgId: a.acc.organization_id,
          accountId: a.acc.id,
          provider: 'google_ads_leads',
          externalId: String(body.lead_id),
          formId: body.form_id != null ? String(body.form_id) : null,
          campaignRef: body.campaign_id != null ? String(body.campaign_id) : null,
          isTest: body.is_test === true,
          ...mapGoogleFields(Array.isArray(body.user_column_data) ? body.user_column_data : []),
        });
      });
      if (!result) return res.status(403).json({ error: 'Invalid key' });
      if (result === 'invalid') return res.status(400).json({ error: 'lead_id is required' });
      return res.status(200).json({});
    } catch (e) {
      next(e);
    }
  });

  // ------------------------------------------------------------ Twilio SMS
  const twilio = express.Router();
  twilio.use(express.urlencoded({ extended: false, limit: '64kb' }));
  const params = (req: Request) => Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
  const signed = (req: Request, authToken: string | undefined) =>
    !!deps.config.voice.publicApiUrl && !!authToken && validTwilioSignature(authToken, `${deps.config.voice.publicApiUrl}${req.originalUrl}`, params(req), req.get('x-twilio-signature'));
  const twiml = (res: Response) => res.status(200).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');

  // Inbound SMS to one of the customer's numbers ("A message comes in" webhook).
  twilio.post('/numbers/:numberId', async (req, res, next) => {
    try {
      const ok = await withServiceContext(deps.db, meta(req), async (tx) => {
        if (!UUID.test(String(req.params.numberId))) return false;
        const num = (await tx.query<Row>(`select n.e164, n.provider_account_id from public.phone_numbers n where n.id = $1 and n.status = 'active'`, [req.params.numberId])).rows[0];
        const a = num ? await account(tx, num.provider_account_id, ['twilio']) : null;
        if (!a || !signed(req, a.creds.authToken)) return false;
        const from = String(req.body?.From ?? '');
        if (/^\+[1-9]\d{6,14}$/.test(from) && req.body?.MessageSid) {
          await recordInbound(tx, { orgId: a.acc.organization_id, accountId: a.acc.id, channel: 'sms', from, to: num!.e164, text: String(req.body?.Body ?? ''), providerMessageId: String(req.body.MessageSid) });
        }
        return true;
      });
      return ok ? twiml(res) : res.status(403).type('text/plain').send('Invalid signature');
    } catch (e) {
      next(e);
    }
  });

  twilio.post('/status', async (req, res, next) => {
    try {
      const ok = await withServiceContext(deps.db, meta(req), async (tx) => {
        const sid = String(req.body?.MessageSid ?? '');
        const msg = sid ? (await tx.query<Row>(`select provider_account_id from public.messages where provider_message_id = $1 and channel = 'sms' limit 1`, [sid])).rows[0] : undefined;
        const a = msg ? await account(tx, msg.provider_account_id, ['twilio']) : null;
        if (!a || !signed(req, a.creds.authToken)) return false;
        const status = TWILIO_SMS_STATUS[String(req.body?.MessageStatus ?? '')];
        if (status) await applyMessageStatus(tx, a.acc.id, sid, status, req.body?.ErrorCode ? `Twilio error ${req.body.ErrorCode}` : null);
        return true;
      });
      return ok ? res.status(204).end() : res.status(403).type('text/plain').send('Invalid signature');
    } catch (e) {
      next(e);
    }
  });
  router.use('/sms/twilio', twilio);
  return router;
}

// ------------------------------------------------------------ email unsubscribe (public page)
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
  `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.4rem">${title}</h1>${body}</body></html>`;

export function createUnsubscribeRouter(deps: AppDeps): express.Router {
  const router = express.Router();
  router.use(express.urlencoded({ extended: false, limit: '4kb' }));

  async function find(tx: Queryable, id: string, token: string) {
    if (!UUID.test(id) || !token) return null;
    const m = (await tx.query<Row>(`select m.id, m.organization_id, m.to_address, m.unsubscribe_hash, c.contact_id from public.messages m join public.conversations c on c.id = m.conversation_id where m.id = $1 and m.channel = 'email'`, [id])).rows[0];
    return m?.unsubscribe_hash && safeEqual(hashToken(token), m.unsubscribe_hash) ? m : null;
  }

  // GET shows a confirmation button, so link scanners cannot unsubscribe people.
  router.get('/:messageId', async (req, res, next) => {
    try {
      const token = String(req.query.token ?? '');
      const m = await withServiceContext(deps.db, { requestId: req.requestId }, (tx) => find(tx, String(req.params.messageId), token));
      if (!m) return res.status(404).type('html').send(page('Link not valid', '<p>This unsubscribe link is not valid.</p>'));
      const action = `?token=${encodeURIComponent(token)}`;
      return res.status(200).type('html').send(page('Unsubscribe', `<p>Stop receiving emails at <b>${String(m.to_address).replace(/[<>&"]/g, '')}</b> from this sender?</p><form method="post" action="${action}"><button type="submit" style="padding:.5rem 1rem">Unsubscribe</button></form>`));
    } catch (e) {
      next(e);
    }
  });

  // POST (the button, or RFC 8058 one-click from the mail client).
  router.post('/:messageId', async (req, res, next) => {
    try {
      const token = String(req.query.token ?? '');
      const done = await withServiceContext(deps.db, { requestId: req.requestId }, async (tx) => {
        const m = await find(tx, String(req.params.messageId), token);
        if (!m) return false;
        await optOut(tx, { orgId: m.organization_id, contactId: m.contact_id, channel: 'email', address: String(m.to_address).toLowerCase(), reason: 'Unsubscribed from an email' });
        return true;
      });
      if (!done) return res.status(404).type('html').send(page('Link not valid', '<p>This unsubscribe link is not valid.</p>'));
      return res.status(200).type('html').send(page('You are unsubscribed', '<p>You will not receive further emails from this sender.</p>'));
    } catch (e) {
      next(e);
    }
  });
  return router;
}
