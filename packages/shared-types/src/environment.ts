/**
 * Integration environments. Strictly separated; never switched automatically.
 * Phase 1 only defines the vocabulary — provider adapters arrive in Phase 5.
 */
export const INTEGRATION_ENVIRONMENTS = ['mock', 'sandbox', 'live'] as const;
export type IntegrationEnvironment = (typeof INTEGRATION_ENVIRONMENTS)[number];

export const ACCOUNT_OWNERSHIP_MODES = ['customer_owned', 'platform_managed'] as const;
export type AccountOwnershipMode = (typeof ACCOUNT_OWNERSHIP_MODES)[number];
