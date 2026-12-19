import { SARVAM_SPEAKERS, SUPPORT_CATEGORIES, SUPPORT_PRIORITIES, SUPPORT_STATUSES } from '@voxlead/shared-types';
import { z } from 'zod';
import { normalizeIndianMobile } from './demo-call.js';

const uuid = z.uuid();
const days = z.coerce.number().int().refine((d) => [7, 30, 90].includes(d), 'Use 7, 30 or 90').default(30);

export const reportQuerySchema = z.object({ days });

// ------------------------------------------------------------------ support
const body = z.string().trim().min(1).max(10000);
export const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(200),
  category: z.enum(SUPPORT_CATEGORIES).default('question'),
  /** Customers choose low/normal/high; "urgent" is set by VoxLead staff. */
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  body,
});
export const ticketReplySchema = z.object({ body });
export const ticketListQuerySchema = z.object({ status: z.enum(SUPPORT_STATUSES).optional() });

export const adminTicketListQuerySchema = z.object({
  status: z.enum(SUPPORT_STATUSES).optional(),
  organizationId: uuid.optional(),
});
export const adminTicketReplySchema = z.object({ body, internal: z.boolean().default(false) });
export const adminTicketUpdateSchema = z
  .object({ status: z.enum(SUPPORT_STATUSES), priority: z.enum(SUPPORT_PRIORITIES), assignedTo: uuid.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

// ------------------------------------------------------------------ Superadmin
export const adminOrganizationsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'suspended', 'deleted']).optional(),
});
export const adminUsersQuerySchema = z.object({ q: z.string().trim().max(120).optional() });
export const suspendOrganizationSchema = z.object({ reason: z.string().trim().min(3).max(500) });

// ------------------------------------------------------------------ platform settings
export const integrationModeSettingSchema = z
  .object({
    mode: z.enum(['mock', 'sandbox', 'live']).nullable(),
    /** Type LIVE to allow live integrations (real customers, real charges). */
    confirm: z.string().optional(),
  })
  .refine((v) => v.mode !== 'live' || v.confirm === 'LIVE', { message: 'Type LIVE to confirm', path: ['confirm'] });

export const publicUrlSettingSchema = z.object({
  /** null = use the .env value. */
  url: z
    .url({ protocol: /^https$/, message: 'Use an https:// address' })
    .max(300)
    .transform((u) => u.replace(/\/+$/, ''))
    .nullable(),
});

export const demoTestersSettingSchema = z.object({
  numbers: z
    .array(
      z.string().transform((v, ctx) => {
        const p = normalizeIndianMobile(v);
        if (!p) {
          ctx.addIssue({ code: 'custom', message: `${v} is not a valid Indian mobile number` });
          return z.NEVER;
        }
        return p;
      }),
    )
    .max(5, 'Up to 5 test numbers')
    .transform((a) => [...new Set(a)]),
  ignoreHours: z.boolean(),
  skipDailyLimits: z.boolean(),
});

const emptyToUndef = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
/** Sarvam voice for the demo call. Omit apiKey to keep the stored one. */
export const demoVoiceSettingSchema = z.object({
  enabled: z.boolean(),
  apiKey: z.preprocess(emptyToUndef, z.string().trim().min(8).max(200).optional()),
  speaker: z.enum(SARVAM_SPEAKERS),
});

/** Plays a short sample with the saved key (or the one typed, before saving). */
export const demoVoiceTestSchema = z.object({
  speaker: z.enum(SARVAM_SPEAKERS),
  language: z.enum(['en-IN', 'hi-IN', 'hinglish', 'mr-IN', 'gu-IN', 'bn-IN', 'ta-IN', 'te-IN', 'kn-IN', 'ml-IN']).default('hi-IN'),
  apiKey: z.preprocess(emptyToUndef, z.string().trim().min(8).max(200).optional()),
});

const secretField = (min: number) => z.preprocess(emptyToUndef, z.string().trim().min(min).max(255).optional());
/**
 * Subscription billing (AI Call Sathi's own Razorpay / Stripe). Omitted secrets keep the
 * stored ones; a provider set to null removes its saved keys. Live needs confirm = "LIVE".
 */
export const billingSettingSchema = z.object({
    mode: z.enum(['mock', 'sandbox', 'live']),
    confirm: z.string().optional(),
    razorpay: z
      .object({
        keyId: z.preprocess(emptyToUndef, z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{8,32}$/, 'Razorpay key id starts with rzp_test_ or rzp_live_').optional()),
        keySecret: secretField(16),
        webhookSecret: secretField(8),
      })
      .nullable()
      .optional(),
    stripe: z
      .object({
        secretKey: z.preprocess(emptyToUndef, z.string().trim().regex(/^sk_(test|live)_[A-Za-z0-9]{16,255}$/, 'Stripe secret key starts with sk_test_ or sk_live_').optional()),
        webhookSecret: z.preprocess(emptyToUndef, z.string().trim().regex(/^whsec_[A-Za-z0-9]{16,255}$/, 'Stripe webhook secret starts with whsec_').optional()),
      })
      .nullable()
      .optional(),
  });

/** MSG91 OTP SMS (AI Call Sathi's own account). Omit authKey to keep the stored one. */
export const otpSmsSettingSchema = z.object({
  enabled: z.boolean(),
  authKey: z.preprocess(emptyToUndef, z.string().trim().regex(/^[A-Za-z0-9]{16,64}$/, 'The MSG91 auth key is 16–64 letters and digits').optional()),
  templateId: z.preprocess(emptyToUndef, z.string().trim().regex(/^[A-Za-z0-9]{8,40}$/, 'Copy the template ID from MSG91 → OTP → Templates').optional()),
});

/** Sends one real test code to a staff mobile with the saved MSG91 settings. */
export const otpTestSchema = z.object({
  phone: z.string().transform((v, ctx) => {
    const p = normalizeIndianMobile(v);
    if (!p) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid Indian mobile number' });
      return z.NEVER;
    }
    return p;
  }),
});

export const demoCallSettingSchema = z.object({
  mode: z.enum(['simulated', 'live']),
  accountSid: z.preprocess(emptyToUndef, z.string().trim().regex(/^AC[0-9a-fA-F]{32}$/, 'Account SID starts with AC and has 34 characters').optional()),
  /** Omit to keep the stored token. */
  authToken: z.preprocess(emptyToUndef, z.string().trim().min(16).max(128).optional()),
  fromNumber: z.preprocess(emptyToUndef, z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +14155550100').optional()),
  verifyServiceSid: z.preprocess(emptyToUndef, z.string().trim().regex(/^VA[0-9a-fA-F]{32}$/, 'Verify Service SID starts with VA and has 34 characters').optional()),
});
