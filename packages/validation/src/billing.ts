import { BILLING_INTERVALS, FEATURE_KEYS, LIMIT_KEYS } from '@voxlead/shared-types';
import { z } from 'zod';

export const planKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9_]{1,39}$/, '2–40 characters: lowercase letters, numbers and underscores');

export const billingIntervalSchema = z.enum(BILLING_INTERVALS);

export const startTrialSchema = z.object({ planKey: planKeySchema });

export const checkoutSchema = z.object({
  planKey: planKeySchema,
  interval: billingIntervalSchema,
});
export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const changePlanSchema = checkoutSchema;
export type ChangePlanInput = z.infer<typeof changePlanSchema>;

/** Mock mode only: simulate the provider's result for a checkout or renewal. */
export const mockOutcomeSchema = z.object({
  outcome: z.enum(['success', 'failure']),
});

// ---------------------------------------------------------------------------
// Superadmin: plan catalog management
// ---------------------------------------------------------------------------
const planNameSchema = z.string().trim().min(1).max(80);
const planDescriptionSchema = z.string().trim().max(500).nullable();

export const createPlanSchema = z.object({
  key: planKeySchema,
  name: planNameSchema,
  description: planDescriptionSchema.optional(),
  isPublic: z.boolean().default(true),
  isCustom: z.boolean().default(false),
  trialDays: z.number().int().min(0).max(90).default(0),
  sortOrder: z.number().int().min(-1000).max(1000).default(0),
});

export const updatePlanSchema = z
  .object({
    name: planNameSchema,
    description: planDescriptionSchema,
    status: z.enum(['active', 'archived']),
    isPublic: z.boolean(),
    isCustom: z.boolean(),
    trialDays: z.number().int().min(0).max(90),
    sortOrder: z.number().int().min(-1000).max(1000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' });

export const createPriceSchema = z.object({
  interval: billingIntervalSchema,
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO currency code'),
  /** Tax-inclusive amount in minor units (paise / cents). */
  amountMinor: z.number().int().min(100).max(99_999_999_999),
  taxRateBps: z.number().int().min(0).max(5000).default(0),
  /** Archive the currently active price for the same interval + currency. */
  replaceActive: z.boolean().default(true),
});

export const updatePriceSchema = z.object({ status: z.enum(['active', 'archived']) });

export const updateEntitlementsSchema = z
  .object({
    features: z.partialRecord(z.enum(FEATURE_KEYS), z.boolean()).default({}),
    /** null = unlimited */
    limits: z.partialRecord(z.enum(LIMIT_KEYS), z.number().int().min(0).max(1_000_000).nullable()).default({}),
  })
  .refine((v) => Object.keys(v.features).length + Object.keys(v.limits).length > 0, {
    message: 'Provide at least one feature or limit',
  });

export const refundSchema = z.object({
  /** Omit for a full refund of the remaining amount. */
  amountMinor: z.number().int().min(1).optional(),
  reason: z.string().trim().min(3).max(500),
});

export const adminSubscriptionsQuerySchema = z.object({
  status: z.enum(['incomplete', 'trialing', 'active', 'past_due', 'paused', 'canceled', 'expired']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
