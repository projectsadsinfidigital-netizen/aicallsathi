/**
 * Public widget endpoints (no sign-in), mounted at /api/v1/widget BEFORE helmet
 * and the dashboard CORS policy, because they are called from customers' websites:
 *   GET  /v1.js                                     the widget script
 *   GET  /sites/:siteKey/config                     forms + chatbot settings
 *   POST /sites/:siteKey/events                     anonymous analytics
 *   POST /sites/:siteKey/forms/:formId/submissions  form → CRM lead
 *   POST /sites/:siteKey/chat                       start a chatbot session
 *   POST /sites/:siteKey/chat/:sessionId/messages
 *   POST /sites/:siteKey/chat/:sessionId/lead       visitor leaves contact details
 * A site answers only when it is verified, active and on a plan with the
 * feature, and only to browsers whose Origin is the verified domain (CORS is
 * reflected per site). Origin checks stop other websites from embedding the
 * widget; they are not authentication, so writes are also rate limited,
 * honeypot-protected and idempotent.
 */
import { withServiceContext, type Queryable } from '@voxlead/database';
import { isReservedTestDomain, widgetChatLeadSchema, widgetChatMessageSchema, widgetChatStartSchema, widgetEventsSchema, widgetSubmitSchema } from '@voxlead/validation';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { WidgetConfigDTO } from '@voxlead/shared-types';
import { HttpError, messageFor } from '../http/errors.js';
import type { AppDeps } from '../types.js';
import { chatLead, chatReply, ingestWebsiteSubmission, startChat, toForm, toWebsite } from './service.js';
import { WIDGET_SCRIPT } from './widget-script.js';

type Row = Record<string, any>;
type Feature = 'website_form_builder' | 'website_chatbot' | 'website_analytics';
const fail = (status: number, code: string, details?: unknown) => new HttpError(status, code, messageFor(code), details);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Browser origin allowed for a site: the domain, www., and optionally subdomains. HTTPS only, except reserved test domains. */
export function originAllowed(site: { domain: string; allow_subdomains: boolean }, origin: string | undefined): boolean {
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isReservedTestDomain(site.domain))) return false;
  return host === site.domain || host === `www.${site.domain}` || (site.allow_subdomains && host.endsWith(`.${site.domain}`));
}

export function createWidgetRouter(deps: AppDeps, limiters: { read: RequestHandler; write: RequestHandler }): express.Router {
  const router = express.Router();
  const svc = <T>(req: Request, fn: (tx: Queryable) => Promise<T>) => withServiceContext(deps.db, { requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') }, fn);

  router.get('/v1.js', limiters.read, (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(WIDGET_SCRIPT);
  });

  // Preflights are not needed (the widget sends text/plain), but answer them politely.
  router.options('/sites/*path', (req, res) => {
    const origin = req.get('origin');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    res.status(204).end();
  });

  // JSON bodies sent as text/plain (or application/json from non-browser clients).
  const body = express.text({ type: () => true, limit: '32kb' });
  const parse = (req: Request) => {
    if (typeof req.body !== 'string' || !req.body) return {};
    try {
      return JSON.parse(req.body);
    } catch {
      throw fail(400, 'INVALID_JSON');
    }
  };

  /** Loads the site, checks verification, plan and origin, and sets CORS headers. */
  const site = (feature?: Feature): RequestHandler => async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const key = String(req.params.siteKey ?? '');
      if (!/^vxs_[A-Za-z0-9_-]{16,64}$/.test(key)) throw fail(404, 'SITE_NOT_AVAILABLE');
      const row = await svc(req, async (tx) =>
        (
          await tx.query<Row>(
            `select w.*, o.status as org_status, app.organization_entitlements(w.organization_id) as ent
               from public.websites w join public.organizations o on o.id = w.organization_id where w.site_key = $1`,
            [key],
          )
        ).rows[0],
      );
      if (!row || row.status !== 'active' || !row.verified_at || row.org_status !== 'active' || !row.ent?.hasAccess || !row.ent?.features?.website_integration) throw fail(404, 'SITE_NOT_AVAILABLE');
      const origin = req.get('origin');
      if (!originAllowed(row as { domain: string; allow_subdomains: boolean }, origin)) throw fail(403, 'ORIGIN_NOT_ALLOWED');
      res.setHeader('Access-Control-Allow-Origin', origin!);
      res.setHeader('Vary', 'Origin');
      if (feature && !row.ent.features[feature]) throw fail(403, 'FEATURE_NOT_IN_PLAN', { feature });
      res.locals.site = row;
      next();
    } catch (e) {
      next(e);
    }
  };

  const handle = (fn: (req: Request, res: Response, s: Row) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await fn(req, res, res.locals.site as Row);
      res.json({ data });
    } catch (e) {
      next(e);
    }
  };

  router.get(
    '/sites/:siteKey/config',
    limiters.read,
    site(),
    handle(async (req, _res, s) => {
      const f = s.ent.features as Record<string, boolean>;
      const forms = f.website_form_builder
        ? (await svc(req, (tx) => tx.query<Row>(`select * from public.website_forms where website_id = $1 and status = 'active' order by created_at`, [s.id]))).rows.map(toForm)
        : [];
      const w = toWebsite(s);
      const chatReady = f.website_chatbot && w.chatbot.enabled && !!w.chatbot.agentId;
      return {
        analytics: !!f.website_analytics && w.analyticsEnabled,
        chatbot: chatReady ? { enabled: true, title: w.chatbot.title, color: w.chatbot.color, consent: w.chatbot.consent } : null,
        forms: forms.map(({ id, name, fields, submitLabel, successMessage, consent }) => ({ id, name, fields, submitLabel, successMessage, consent })),
      } satisfies WidgetConfigDTO;
    }),
  );

  router.post(
    '/sites/:siteKey/events',
    limiters.read,
    body,
    site('website_analytics'),
    handle(async (req, res, s) => {
      const b = widgetEventsSchema.parse(parse(req));
      if (!s.analytics_enabled) return { accepted: 0 };
      const hostOf = (v?: string) => {
        try {
          return v ? new URL(v).hostname.toLowerCase().slice(0, 253) : null;
        } catch {
          return null;
        }
      };
      // Only the path is stored (query strings can contain personal data).
      const pathOf = (v?: string) => (v ? (v.split(/[?#]/)[0] ?? '').slice(0, 500) || '/' : null);
      await svc(req, async (tx) => {
        for (const e of b.events) {
          await tx.query(
            `insert into public.website_events (organization_id, website_id, event_type, visitor_id, path, referrer_host, utm_source, utm_medium, utm_campaign, form_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [s.organization_id, s.id, e.type, b.visitorId, pathOf(e.path), hostOf(e.referrer), e.utmSource ?? null, e.utmMedium ?? null, e.utmCampaign ?? null, e.formId ?? null],
          );
        }
      });
      res.status(202);
      return { accepted: b.events.length };
    }),
  );

  router.post(
    '/sites/:siteKey/forms/:formId/submissions',
    limiters.write,
    body,
    site('website_form_builder'),
    handle(async (req, res, s) => {
      if (!UUID_RE.test(String(req.params.formId))) throw fail(404, 'FORM_NOT_FOUND');
      const b = widgetSubmitSchema.parse(parse(req));
      const r = await svc(req, async (tx) => {
        const form = (await tx.query<Row>(`select * from public.website_forms where id = $1 and website_id = $2 and status = 'active'`, [req.params.formId, s.id])).rows[0];
        if (!form) throw fail(404, 'FORM_NOT_FOUND');
        return ingestWebsiteSubmission(tx, s, form, b);
      });
      res.status(201);
      return { received: true, message: r.successMessage };
    }),
  );

  router.post(
    '/sites/:siteKey/chat',
    limiters.write,
    body,
    site('website_chatbot'),
    handle(async (req, res, s) => {
      if (!s.chatbot_enabled) throw fail(404, 'CHATBOT_NOT_AVAILABLE');
      const b = widgetChatStartSchema.parse(parse(req));
      const r = await svc(req, (tx) => startChat(tx, s, b));
      res.status(201);
      return r;
    }),
  );

  const sessionId = (req: Request) => {
    if (!UUID_RE.test(String(req.params.sessionId))) throw fail(404, 'CHAT_NOT_FOUND');
    return String(req.params.sessionId);
  };
  router.post(
    '/sites/:siteKey/chat/:sessionId/messages',
    limiters.read,
    body,
    site('website_chatbot'),
    handle(async (req, _res, s) => {
      const b = widgetChatMessageSchema.parse(parse(req));
      return svc(req, (tx) => chatReply(tx, s, sessionId(req), b));
    }),
  );
  router.post(
    '/sites/:siteKey/chat/:sessionId/lead',
    limiters.write,
    body,
    site('website_chatbot'),
    handle(async (req, res, s) => {
      const b = widgetChatLeadSchema.parse(parse(req));
      await svc(req, (tx) => chatLead(tx, s, sessionId(req), b));
      res.status(201);
      return { received: true };
    }),
  );

  return router;
}
