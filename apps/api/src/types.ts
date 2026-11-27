import type { AuthClaims, Database } from '@voxlead/database';
import type { OrganizationStatus, PermissionKey, RoleKey } from '@voxlead/shared-types';
import type { Logger } from 'pino';
import type { TokenVerifier } from './auth/token-verifier.js';
import type { ApiConfig } from './config.js';

export interface AppDeps {
  config: ApiConfig;
  db: Database;
  verifyToken: TokenVerifier;
  logger: Logger;
}

export interface OrgContext {
  id: string;
  memberId: string;
  role: RoleKey;
  status: OrganizationStatus;
  permissions: ReadonlySet<PermissionKey>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      auth?: { claims: AuthClaims; userId: string };
      org?: OrgContext;
    }
  }
}
