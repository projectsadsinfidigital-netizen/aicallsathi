import cors from 'cors';
import express, { type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { errorHandler, notFoundHandler } from './http/error-handler.js';
import { HttpError, messageFor } from './http/errors.js';
import { requestId } from './http/middleware.js';
import { buildRouter, type RouteDef } from './http/route.js';
import { createProviderRegistry } from './billing/providers/index.js';
import { attachBillingRegistry } from './platform/settings.js';
import { BillingService } from './billing/service.js';
import { adminBillingRoutes } from './modules/admin-billing.js';
import { auditRoutes } from './modules/audit.js';
import { billingRoutes } from './modules/billing.js';
import { crmRoutes } from './modules/crm.js';
import { agentRoutes } from './modules/agents.js';
import { integrationRoutes } from './modules/integrations.js';
import { callRoutes } from './modules/calls.js';
import { automationRoutes } from './modules/automation.js';
import { messagingRoutes } from './modules/messaging.js';
import { publicApiRoutes } from './modules/public-api.js';
import { websiteRoutes } from './modules/websites.js';
import { reportRoutes } from './modules/reports.js';
import { supportRoutes } from './modules/support.js';
import { adminRoutes } from './modules/admin.js';
import { developerRoutes } from './modules/developer.js';
import { demoCallRoutes } from './modules/demo-call.js';
import { adminSettingsRoutes } from './modules/admin-settings.js';
import { createDemoCallWebhookRouter } from './demo-call/webhooks.js';
import { createWidgetRouter } from './website/public.js';
import { createMessagingWebhookRouter, createUnsubscribeRouter } from './messaging/webhooks.js';
import { Scheduler } from './automation/scheduler.js';
import { VoiceService } from './voice/service.js';
import { createTwilioVoiceRouter } from './voice/webhooks.js';
import { createExotelVoiceRouter } from './voice/exotel-webhooks.js';
import { healthRoutes } from './modules/health.js';
import { systemRoutes } from './modules/system.js';
import { Metrics, metricsMiddleware } from './monitoring/metrics.js';
import { invitationRoutes } from './modules/invitations.js';
import { meRoutes } from './modules/me.js';
import { memberRoutes } from './modules/members.js';
import { organizationRoutes } from './modules/organizations.js';
import { buildOpenApiDocument } from './openapi.js';
import type { AppDeps } from './types.js';

export const API_BASE_PATH = '/api/v1';

/** Request headers that carry credentials or signatures: never logged. */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-voxlead-token"]',
  'req.headers["x-twilio-signature"]',
  'req.headers["x-hub-signature-256"]',
  'req.headers["x-razorpay-signature"]',
  'req.headers["stripe-signature"]',
];

const SECRET_PARAM = /token|key|secret|signature|sig|code|challenge|password/i;

/** Replaces the values of secret-looking query parameters with "[redacted]". */
export function redactUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  const q = url.indexOf('?');
  if (q < 0) return url;
  const params = url
    .slice(q + 1)
    .split('&')
    .map((pair) => {
      const name = pair.split('=')[0] ?? '';
      let decoded = name;
      try {
        decoded = decodeURIComponent(name);
      } catch {
        /* keep raw */
      }
      return SECRET_PARAM.test(decoded) ? `${name}=[redacted]` : pair;
    });
  return `${url.slice(0, q)}?${params.join('&')}`;
}

export const allRoutes: RouteDef[] = [
  ...healthRoutes,
  ...meRoutes,
  ...organizationRoutes,
  ...memberRoutes,
  ...invitationRoutes,
  ...auditRoutes,
  ...billingRoutes,
  ...adminBillingRoutes,
  ...crmRoutes,
  ...agentRoutes,
  ...integrationRoutes,
  ...callRoutes,
  ...automationRoutes,
  ...messagingRoutes,
  ...publicApiRoutes,
  ...websiteRoutes,
  ...reportRoutes,
  ...supportRoutes,
  ...adminRoutes,
  ...developerRoutes,
  ...demoCallRoutes,
  ...adminSettingsRoutes,
  ...systemRoutes,
];

export function createApp(inputDeps: AppDeps): Express {
  const billingProviders = inputDeps.billingProviders ?? createProviderRegistry(inputDeps.config.billing);
  // Built from config: Superadmin billing-key changes rebuild it in place (platform/settings.ts).
  if (!inputDeps.billingProviders) attachBillingRegistry(inputDeps.config, billingProviders);
  const deps: AppDeps = {
    ...inputDeps,
    billingProviders,
    billing:
      inputDeps.billing ??
      new BillingService({ db: inputDeps.db, config: inputDeps.config, logger: inputDeps.logger, providers: billingProviders }),
  };
  deps.voice ??= new VoiceService({ db: deps.db, config: deps.config, logger: deps.logger, fetch: deps.providerFetch ?? fetch });
  deps.metrics ??= new Metrics();
  const { config, logger } = deps;
  const app = express();
  app.locals.scheduler = new Scheduler(deps);
  app.locals.metrics = deps.metrics;
  app.locals.voice = deps.voice;

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);
  app.set('query parser', 'simple');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      redact: LOG_REDACT_PATHS,
      // Webhook and unsubscribe links carry secrets in the query string; never log their values.
      serializers: {
        req: (r: { url?: string; query?: unknown }) => {
          r.url = redactUrl(r.url);
          delete r.query; // the parsed copy of the same query string
          return r;
        },
      },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      autoLogging: { ignore: (req) => req.url?.startsWith(`${API_BASE_PATH}/health`) ?? false },
    }),
  );
  app.use(metricsMiddleware(deps.metrics, API_BASE_PATH));
  const limitHandler = (_req: express.Request, _res: express.Response, next: express.NextFunction) =>
    next(new HttpError(429, 'RATE_LIMITED', messageFor('RATE_LIMITED')));
  // In-memory store: fine for a single API instance. Use a Redis store when scaling out.
  const globalLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    limit: config.rateLimit.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: limitHandler,
  });
  const sensitiveLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    limit: config.rateLimit.sensitiveMax,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'sensitive',
    handler: limitHandler,
  });

  // Website widget: called from customers' websites, so it sets its own per-site
  // CORS (verified domain only) and is mounted before helmet and the dashboard CORS.
  app.use(`${API_BASE_PATH}/widget`, createWidgetRouter(deps, { read: globalLimiter, write: sensitiveLimiter }));

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-Api-Key'],
      exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
      credentials: false,
      maxAge: 600,
    }),
  );

  // Payment provider webhooks need the exact raw bytes for signature checks, so
  // they are registered BEFORE the JSON body parser. No user auth: the HMAC
  // signature (verified in BillingService.handleWebhook) is the authentication.
  const webhookHandler =
    (provider: 'razorpay' | 'stripe'): express.RequestHandler =>
    async (req, res, next) => {
      try {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const headers: Record<string, string | undefined> = {};
        for (const [key, value] of Object.entries(req.headers)) headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
        const result = await deps.billing!.handleWebhook(provider, raw, headers, {
          requestId: req.requestId,
          ip: req.ip,
          userAgent: req.get('user-agent'),
        });
        res.status(200).json({ data: { received: true, duplicate: result.duplicate } });
      } catch (error) {
        next(error);
      }
    };
  const rawBody = express.raw({ type: () => true, limit: '1mb' });
  app.post(`${API_BASE_PATH}/webhooks/razorpay`, globalLimiter, rawBody, webhookHandler('razorpay'));
  app.post(`${API_BASE_PATH}/webhooks/stripe`, globalLimiter, rawBody, webhookHandler('stripe'));
  // Twilio voice webhooks (form-encoded, signature-verified with each customer's own auth token).
  app.use(`${API_BASE_PATH}/webhooks/voice/twilio`, globalLimiter, createTwilioVoiceRouter(deps, deps.voice));
  // Exotel call status callbacks (unsigned by Exotel; each URL carries a per-call token).
  app.use(`${API_BASE_PATH}/webhooks/voice/exotel`, globalLimiter, createExotelVoiceRouter(deps, deps.voice));
  app.use(`${API_BASE_PATH}/webhooks/demo-call`, globalLimiter, createDemoCallWebhookRouter(deps));
  // Messaging + lead form webhooks (Meta, Google, Twilio SMS), verified with each customer's own secrets.
  app.use(`${API_BASE_PATH}/webhooks`, globalLimiter, createMessagingWebhookRouter(deps));
  // Email unsubscribe pages (token in the link; no sign-in).
  app.use(`${API_BASE_PATH}/public/unsubscribe`, sensitiveLimiter, createUnsubscribeRouter(deps));

  app.use(express.json({ limit: '100kb', strict: true }));

  if (config.enableApiDocs) {
    const document = buildOpenApiDocument(allRoutes, API_BASE_PATH);
    app.get(`${API_BASE_PATH}/openapi.json`, (_req, res) => res.json(document));
    app.use('/api/docs', helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(document));
  }

  app.use(API_BASE_PATH, globalLimiter, buildRouter(allRoutes, deps, { sensitive: sensitiveLimiter }));

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
