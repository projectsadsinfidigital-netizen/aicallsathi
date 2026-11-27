import { withUserContext, type Queryable } from '@voxlead/database';
import type { PermissionKey } from '@voxlead/shared-types';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { z } from 'zod';
import type { AppDeps, OrgContext } from '../types.js';
import { HttpError } from './errors.js';
import {
  loadOrganization,
  requireActiveOrganization,
  requireAuth,
  requireBilling,
  requirePermission,
  requireSuperadmin,
  type BillingGate,
} from './middleware.js';

export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

export interface HandlerContext<B, Q> {
  req: Request;
  res: Response;
  deps: AppDeps;
  body: B;
  query: Q;
  params: Record<string, string>;
  /** Authenticated user id (only for routes with auth). */
  userId: string;
  /** Organization context (only for routes under /organizations/:orgId). */
  org: OrgContext;
  /** Run SQL as the current user with Row Level Security enforced. */
  asUser: <T>(fn: (tx: Queryable) => Promise<T>) => Promise<T>;
}

export interface HandlerResult {
  status?: number;
  data?: unknown;
  /** Send a file download instead of the JSON envelope. */
  file?: { contentType: string; filename: string; body: string };
}

export interface RouteDef<BS extends z.ZodType = z.ZodType, QS extends z.ZodType = z.ZodType> {
  method: HttpMethod;
  /** Express-style path relative to /api/v1, e.g. /organizations/:orgId */
  path: string;
  summary: string;
  tag: string;
  /** Defaults to true. */
  auth?: boolean;
  permission?: PermissionKey;
  /** Platform Superadmins only. */
  superadmin?: boolean;
  /** Subscription / entitlement enforcement (routes under /organizations/:orgId). */
  billing?: BillingGate;
  /** Reject writes while the organization is suspended. */
  requireActiveOrg?: boolean;
  /** Apply the stricter "sensitive" rate limit. */
  sensitive?: boolean;
  body?: BS;
  query?: QS;
  /** Documented responses: status -> description. */
  responses: Record<number, string>;
  handler: (ctx: HandlerContext<z.output<BS>, z.output<QS>>) => Promise<HandlerResult | void>;
}

/** Identity helper that preserves generic inference for body/query schemas. */
export function defineRoute<BS extends z.ZodType = z.ZodNever, QS extends z.ZodType = z.ZodNever>(
  def: RouteDef<BS, QS>,
): RouteDef {
  return def as unknown as RouteDef;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Any `:xxxId` path param must be a UUID; malformed ids are reported as 404. */
const validateIdParams: RequestHandler = (req, _res, next) => {
  for (const [key, value] of Object.entries(req.params)) {
    if (key.endsWith('Id') && !UUID_RE.test(String(value))) {
      return next(new HttpError(404, 'NOT_FOUND', 'The requested resource was not found.'));
    }
  }
  next();
};

export function buildRouter(
  routes: RouteDef[],
  deps: AppDeps,
  limiters: { sensitive: RequestHandler },
): express.Router {
  const router = express.Router();

  for (const def of routes) {
    const chain: RequestHandler[] = [];
    if (def.sensitive) chain.push(limiters.sensitive);
    chain.push(validateIdParams);
    if (def.auth !== false) chain.push(requireAuth(deps));
    if (def.path.includes(':orgId')) chain.push(loadOrganization(deps));
    if (def.superadmin) chain.push(requireSuperadmin(deps));
    if (def.requireActiveOrg) chain.push(requireActiveOrganization);
    if (def.permission) chain.push(requirePermission(def.permission));
    if (def.billing) chain.push(requireBilling(deps, def.billing));

    chain.push(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = def.body ? def.body.parse(req.body ?? {}) : undefined;
        const query = def.query ? def.query.parse(req.query) : undefined;
        const meta = { requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') };
        const ctx: HandlerContext<unknown, unknown> = {
          req,
          res,
          deps,
          body,
          query,
          params: req.params as Record<string, string>,
          userId: req.auth?.userId ?? '',
          org: req.org as OrgContext,
          asUser: (fn) => {
            if (!req.auth) throw new HttpError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
            return withUserContext(deps.db, req.auth.claims, meta, fn);
          },
        };
        const result = (await def.handler(ctx as never)) ?? {};
        if (result.file) {
          res.setHeader('Content-Type', result.file.contentType);
          res.setHeader('Content-Disposition', `attachment; filename="${result.file.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).send(result.file.body);
          return;
        }
        const status = result.status ?? (result.data === undefined ? 204 : 200);
        if (status === 204) res.status(204).end();
        else res.status(status).json({ data: result.data });
      } catch (error) {
        next(error);
      }
    });

    router[def.method](def.path, ...chain);
  }
  return router;
}
