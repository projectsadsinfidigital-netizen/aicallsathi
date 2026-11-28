import { API_KEY_SCOPES, CONSENT_CHANNELS, MESSAGE_CHANNELS } from '@voxlead/shared-types';
import { z } from 'zod';

const uuid = z.uuid();

/** Send to a lead (or reply in an existing conversation). Either text or a template. */
export const sendMessageSchema = z
  .object({
    channel: z.enum(MESSAGE_CHANNELS),
    providerAccountId: uuid,
    leadId: uuid.optional(),
    conversationId: uuid.optional(),
    /** SMS: the sending number (one of the account's SMS-enabled numbers). */
    fromNumberId: uuid.optional(),
    text: z.string().trim().min(1).max(4000).optional(),
    subject: z.string().trim().min(1).max(300).optional(),
    templateId: uuid.optional(),
  })
  .refine((v) => !!v.leadId || !!v.conversationId, { message: 'Choose a lead or a conversation', path: ['leadId'] })
  .refine((v) => !!v.text || !!v.templateId, { message: 'Write a message or choose a template', path: ['text'] });

export const messageTemplateSchema = z.object({
  channel: z.enum(MESSAGE_CHANNELS),
  name: z.string().trim().min(1).max(512),
  language: z.string().trim().max(15).optional(),
  category: z.string().trim().max(30).optional(),
  subject: z.string().trim().max(300).optional(),
  body: z.string().trim().min(1).max(5000),
  /** WhatsApp: how to fill {{1}}, {{2}}… e.g. ["{{first_name}}", "Saturday"]. */
  variables: z.array(z.string().max(200)).max(20).default([]),
});

export const conversationListQuerySchema = z.object({
  channel: z.enum(MESSAGE_CHANNELS).optional(),
  leadId: uuid.optional(),
});

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length),
  expiresInDays: z.number().int().min(1).max(730).nullable().optional(),
});

/** Public API: create a lead. Consent evidence is optional and recorded per channel. */
export const publicCreateLeadSchema = z.object({
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
  email: z.email().max(320).optional(),
  phone: z.string().trim().max(40).optional(),
  company: z.string().trim().max(200).optional(),
  title: z.string().trim().max(200).optional(),
  requirements: z.string().trim().max(5000).optional(),
  location: z.string().trim().max(200).optional(),
  utmSource: z.string().trim().max(200).optional(),
  utmMedium: z.string().trim().max(200).optional(),
  utmCampaign: z.string().trim().max(200).optional(),
  consents: z
    .array(
      z.object({
        channel: z.enum(CONSENT_CHANNELS),
        purpose: z.string().trim().min(1).max(200),
        evidence: z.string().trim().min(5).max(2000),
        policyVersion: z.string().trim().max(50).optional(),
      }),
    )
    .max(4)
    .optional(),
}).refine((v) => !!v.email || !!v.phone, { message: 'Provide an email or a phone number', path: ['email'] });

export const publicLeadListQuerySchema = z.object({
  updatedSince: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
