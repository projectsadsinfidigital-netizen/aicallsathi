import type { AuthClaims, Database } from '@voxlead/database';
import type { OrganizationStatus, PermissionKey, RoleKey } from '@voxlead/shared-types';
import type { Logger } from 'pino';
import type { TokenVerifier } from './auth/token-verifier.js';
import type { ProviderRegistry } from './billing/providers/index.js';
import type { BillingService } from './billing/service.js';
import type { VoiceService } from './voice/service.js';
import type { DnsDeps } from './website/verify.js';
import type { ApiConfig } from './config.js';
import type { Metrics } from './monitoring/metrics.js';

export interface AppDeps {
  config: ApiConfig;
  db: Database;
  verifyToken: TokenVerifier;
  logger: Logger;
  /** Payment providers for VoxLead subscription billing. Defaults from config.billing. */
  billingProviders?: ProviderRegistry;
  /** Created by createApp. */
  billing?: BillingService;
  /** HTTP client for customer provider APIs (stubbed in tests). Defaults to global fetch. */
  providerFetch?: typeof fetch;
  /** Created by createApp. */
  voice?: VoiceService;
  /** DNS used for website domain verification (stubbed in tests). Defaults to the system resolver. */
  dns?: DnsDeps;
  /** In-process request/job metrics. Created by createApp. */
  metrics?: Metrics;
}

/** Billing state attached by the billing gate middleware (see RouteDef.billing). */
export interface BillingGateState {
  hasAccess: boolean;
  state: string;
  features: Record<string, boolean>;
  limits: Record<string, number | null>;
  usage: Record<string, number>;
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
      billingState?: BillingGateState;
    }
  }
}
