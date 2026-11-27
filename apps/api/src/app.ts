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
import { auditRoutes } from './modules/audit.js';
import { healthRoutes } from './modules/health.js';
import { invitationRoutes } from './modules/invitations.js';
import { meRoutes } from './modules/me.js';
import { memberRoutes } from './modules/members.js';
import { organizationRoutes } from './modules/organizations.js';
import { buildOpenApiDocument } from './openapi.js';
import type { AppDeps } from './types.js';

export const API_BASE_PATH = '/api/v1';

export const allRoutes: RouteDef[] = [
  ...healthRoutes,
  ...meRoutes,
  ...organizationRoutes,
  ...memberRoutes,
  ...invitationRoutes,
  ...auditRoutes,
];

export function createApp(deps: AppDeps): Express {
  const { config, logger } = deps;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);
  app.set('query parser', 'simple');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      autoLogging: { ignore: (req) => req.url?.startsWith(`${API_BASE_PATH}/health`) ?? false },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
      exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
      credentials: false,
      maxAge: 600,
    }),
  );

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
