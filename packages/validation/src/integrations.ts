import { INTEGRATION_ENVIRONMENTS } from '@voxlead/shared-types';
import { z } from 'zod';

const fieldValues = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/), z.string().trim().max(500));

export const connectProviderSchema = z.object({
  provider: z.string().trim().regex(/^[a-z][a-z0-9_]{1,39}$/),
  environment: z.enum(INTEGRATION_ENVIRONMENTS),
  displayName: z.string().trim().min(1).max(80).optional(),
  credentials: fieldValues.default({}),
  config: fieldValues.default({}),
  /** Required to connect a LIVE account (real traffic and real charges on the customer's account). */
  confirmLive: z.boolean().default(false),
});
export type ConnectProviderInput = z.input<typeof connectProviderSchema>;

export const updateProviderAccountSchema = z
  .object({ displayName: z.string().trim().min(1).max(80), config: fieldValues })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const rotateCredentialsSchema = z.object({ credentials: fieldValues });

export const addPhoneNumberSchema = z.object({
  e164: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Use E.164 format, e.g. +919876543210'),
  friendlyName: z.string().trim().max(120).optional(),
  voiceEnabled: z.boolean().default(true),
  smsEnabled: z.boolean().default(false),
});
