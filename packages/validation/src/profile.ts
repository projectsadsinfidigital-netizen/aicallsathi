import { z } from 'zod';
import { timezoneSchema, uuidSchema } from './common.js';

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120).nullable(),
    avatarUrl: z.url({ protocol: /^https$/ }).max(2048).nullable(),
    locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a locale like en or en-IN'),
    timezone: timezoneSchema,
    defaultOrganizationId: uuidSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' });
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
