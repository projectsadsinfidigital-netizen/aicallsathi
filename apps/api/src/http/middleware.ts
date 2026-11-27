import { randomUUID } from 'node:crypto';
import { withUserContext } from '@voxlead/database';
import type { FeatureKey, LimitKey, OrganizationStatus, PermissionKey, RoleKey } from '@voxlead/shared-types';
import type { RequestHandler } from 'express';
import type { AppDeps, BillingGateState } from '../types.js';
import { HttpError, messageFor } from './errors.js';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;

/** Accepts a well-formed incoming X-Request-Id or generates one. */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get('x-request-id');
  req.requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
};

export function requireAuth(deps: AppDeps): RequestHandler {
  return async (req, res, next) => {
    try {
      const header = req.get('authorization') ?? '';
      const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i.exec(header);
      if (!match?.[1]) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        throw new HttpError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
      }
      const claims = await deps.verifyToken(match[1]);
      req.auth = { claims, userId: claims.sub };
      next();
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
      next(error);
    }
  };
}

interface MembershipRow {
  member_id: string;
  role: RoleKey;
  status: OrganizationStatus;
  permissions: PermissionKey[];
}

/**
 * Resolves :orgId to the caller's active membership. Runs under RLS, so a
 * non-member gets the same 404 as a non-existent organization (no existence
 * oracle). Deleted organizations are invisible to members by policy.
 */
export function loadOrganization(deps: AppDeps): RequestHandler {
  return async (req, _res, next) => {
    try {
      const orgId = String(req.params.orgId);
      const auth = req.auth;
      if (!auth) throw new HttpError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
      const { rows } = await withUserContext(
        deps.db,
        auth.claims,
        { requestId: req.requestId, ip: req.ip, userAgent: req.get('user-agent') },
        (tx) =>
          tx.query<MembershipRow>(
            `select m.id as member_id, r.key as role, o.status,
                    coalesce(array_agg(p.key order by p.key) filter (where p.key is not null), '{}') as permissions
               from public.organization_members m
               join public.organizations o on o.id = m.organization_id
               join public.roles r on r.id = m.role_id
               left join public.role_permissions rp on rp.role_id = r.id
               left join public.permissions p on p.id = rp.permission_id
              where m.organization_id = $1 and m.user_id = auth.uid() and m.status = 'active'
              group by m.id, r.key, o.status`,
            [orgId],
          ),
      );
      const row = rows[0];
      if (!row) throw new HttpError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
      req.org = {
        id: orgId,
        memberId: row.member_id,
        role: row.role,
        status: row.status,
        permissions: new Set(row.permissions),
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const requireActiveOrganization: RequestHandler = (req, _res, next) => {
  if (req.org?.status !== 'active') {
    return next(new HttpError(403, 'ORGANIZATION_SUSPENDED', 'This organization is suspended. Contact support.'));
  }
  next();
};

/** Platform Superadmins only (public.platform_admins), checked in the database. */
export function requireSuperadmin(deps: AppDeps): RequestHandler {
  return async (req, _res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new HttpError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
      const { rows } = await withUserContext(deps.db, auth.claims, { requestId: req.requestId }, (tx) =>
        tx.query<{ ok: boolean }>(`select app.is_superadmin() as ok`),
      );
      if (!rows[0]?.ok) throw new HttpError(403, 'SUPERADMIN_REQUIRED', messageFor('SUPERADMIN_REQUIRED'));
      next();
    } catch (error) {
      next(error);
    }
  };
}

export interface BillingGate {
  /** Require a subscription state that grants access (trialing/active/grace). */
  access?: boolean;
  /** Require a plan feature. */
  feature?: FeatureKey;
  /** Require headroom under a plan limit (currently: team_members). */
  limit?: LimitKey;
}

/**
 * Entitlement enforcement in the backend. Reads the access state computed by the
 * database (public.get_billing_state) for the :orgId organization.
 */
export function requireBilling(deps: AppDeps, gate: BillingGate): RequestHandler {
  return async (req, _res, next) => {
    try {
      const auth = req.auth;
      if (!auth || !req.org) throw new HttpError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
      const { rows } = await withUserContext(deps.db, auth.claims, { requestId: req.requestId }, (tx) =>
        tx.query<{ state: BillingGateState }>(`select public.get_billing_state($1) as state`, [req.org!.id]),
      );
      const state = rows[0]!.state;
      req.billingState = state;
      if ((gate.access || gate.feature || gate.limit) && !state.hasAccess) {
        throw new HttpError(402, 'SUBSCRIPTION_REQUIRED', messageFor('SUBSCRIPTION_REQUIRED'), { state: state.state });
      }
      if (gate.feature && !state.features[gate.feature]) {
        throw new HttpError(402, 'FEATURE_NOT_IN_PLAN', messageFor('FEATURE_NOT_IN_PLAN'), { feature: gate.feature });
      }
      if (gate.limit) {
        const limit = state.limits[gate.limit];
        const used = state.usage[gate.limit] ?? 0;
        if (limit !== null && limit !== undefined && used >= limit) {
          throw new HttpError(402, 'PLAN_LIMIT_REACHED', messageFor('PLAN_LIMIT_REACHED'), { limit: gate.limit, max: limit, used });
        }
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requirePermission(permission: PermissionKey): RequestHandler {
  return (req, _res, next) => {
    if (!req.org?.permissions.has(permission)) {
      return next(
        new HttpError(403, 'MISSING_PERMISSION', 'You do not have permission to perform this action.', {
          permission,
        }),
      );
    }
    next();
  };
}
