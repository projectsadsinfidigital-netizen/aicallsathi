import { ROLE_KEYS } from '@voxlead/shared-types';
import { z } from 'zod';
import { countryCodeSchema, emailSchema, timezoneSchema } from './common.js';

export const roleKeySchema = z.enum(ROLE_KEYS);

export const organizationNameSchema = z
  .string()
  .trim()
  .min(2, 'Use at least 2 characters')
  .max(120, 'Use at most 120 characters');

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,
    '3–63 characters: lowercase letters, numbers and hyphens; cannot start or end with a hyphen',
  );

export const createOrganizationSchema = z.object({
  name: organizationNameSchema,
  slug: slugSchema.optional(),
  countryCode: countryCodeSchema.optional(),
  defaultTimezone: timezoneSchema.default('UTC'),
});
export type CreateOrganizationInput = z.input<typeof createOrganizationSchema>;

export const updateOrganizationSchema = z
  .object({
    name: organizationNameSchema,
    countryCode: countryCodeSchema.nullable(),
    defaultTimezone: timezoneSchema,
    logoUrl: z.url({ protocol: /^https$/ }).max(2048).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' });
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;

export const deleteOrganizationSchema = z.object({
  confirmSlug: z.string().trim().min(1, 'Type the organization slug to confirm'),
});

export const inviteMemberSchema = z.object({
  email: emailSchema,
  role: roleKeySchema,
  expiresInDays: z.coerce.number().int().min(1).max(30).default(7),
});
export type InviteMemberInput = z.input<typeof inviteMemberSchema>;

export const updateMemberSchema = z
  .object({
    role: roleKeySchema,
    status: z.enum(['active', 'suspended']),
  })
  .partial()
  .refine((v) => v.role !== undefined || v.status !== undefined, {
    message: 'Provide role and/or status',
  });
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

/** Invitation tokens are 32 random bytes, base64url-encoded (43 chars). */
export const invitationTokenSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid invitation token');

export const acceptInvitationSchema = z.object({ token: invitationTokenSchema });

/**
 * Derive a URL-safe slug from an organization name. A random suffix keeps
 * slugs unique without revealing whether a given name is already taken.
 */
export function slugify(name: string, suffix?: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  const safeBase = base.length >= 2 ? base : `org${base}`;
  return suffix ? `${safeBase}-${suffix}` : safeBase;
}
