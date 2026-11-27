import {
  CALL_OUTCOMES,
  CUSTOM_FIELD_TYPES,
  LEAD_SORTS,
  PURCHASE_TIMELINES,
  SCORING_CRITERIA,
  STAGE_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
} from '@voxlead/shared-types';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { z } from 'zod';

/**
 * Normalizes a phone number to E.164 (+919876543210). Numbers without a country
 * prefix use `defaultCountry` (the organization's country). Returns null when invalid.
 */
export function normalizePhone(input: string, defaultCountry?: string | null): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const parsed = parsePhoneNumberFromString(raw, (defaultCountry ?? undefined) as CountryCode | undefined);
  return parsed?.isValid() ? parsed.number : null;
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const uuid = z.uuid();
const keySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9_]{1,39}$/, '2–40 characters: lowercase letters, numbers, underscores');
const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex color like #4f46e5');

export const contactInputSchema = z.object({
  firstName: optionalText(80),
  lastName: optionalText(80),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(320)
    .transform((v) => (v === '' ? null : v))
    .pipe(z.email('Enter a valid email address').nullable())
    .nullable()
    .optional(),
  /** Any format; normalized to E.164 by the API using the organization's country. */
  phone: optionalText(40),
  company: optionalText(120),
  jobTitle: optionalText(120),
  city: optionalText(80),
  region: optionalText(80),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullable().optional(),
  doNotContact: z.boolean().optional(),
  doNotContactReason: optionalText(200),
});
export type ContactInput = z.input<typeof contactInputSchema>;

const leadFields = {
  title: optionalText(200),
  stageId: uuid.optional(),
  sourceId: uuid.nullable().optional(),
  assignedTo: uuid.nullable().optional(),
  requirements: optionalText(2000),
  budgetAmount: z.number().min(0).max(999_999_999_999).nullable().optional(),
  budgetCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable().optional(),
  location: optionalText(200),
  purchaseTimeline: z.enum(PURCHASE_TIMELINES).optional(),
  appointmentInterest: z.boolean().optional(),
  lastCallOutcome: z.enum(CALL_OUTCOMES).nullable().optional(),
  utmSource: optionalText(200),
  utmMedium: optionalText(200),
  utmCampaign: optionalText(200),
  utmTerm: optionalText(200),
  utmContent: optionalText(200),
  referrerUrl: optionalText(2048),
  landingPageUrl: optionalText(2048),
  lostReason: optionalText(500),
  tagIds: z.array(uuid).max(50).optional(),
  /** Custom field values by field KEY; null clears the value. */
  customValues: z.record(z.string().max(40), z.unknown()).optional(),
};

export const createLeadSchema = z
  .object({
    contact: contactInputSchema,
    /** Create a new lead even if this contact already has an open lead. */
    allowDuplicate: z.boolean().default(false),
    ...leadFields,
  })
  .refine((v) => !!(v.contact.firstName || v.contact.lastName || v.contact.email || v.contact.phone || v.contact.company), {
    message: 'Provide at least a name, email, phone or company',
    path: ['contact'],
  });
export type CreateLeadInput = z.input<typeof createLeadSchema>;

export const updateLeadSchema = z
  .object(leadFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' });
export type UpdateLeadInput = z.input<typeof updateLeadSchema>;

const csvList = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(uuid).max(20));

export const leadListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  stageIds: csvList.optional(),
  sourceId: uuid.optional(),
  /** 'me', 'unassigned' or a user id */
  assignedTo: z.union([z.literal('me'), z.literal('unassigned'), uuid]).optional(),
  tagId: uuid.optional(),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  maxScore: z.coerce.number().int().min(0).max(100).optional(),
  createdFrom: z.iso.date().optional(),
  createdTo: z.iso.date().optional(),
  followUpDue: z.enum(['overdue', 'today', 'upcoming']).optional(),
  sort: z.enum(LEAD_SORTS).default('created_desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type LeadListQuery = z.infer<typeof leadListQuerySchema>;

export const bulkLeadActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('assign'), leadIds: z.array(uuid).min(1).max(500), assignedTo: uuid.nullable() }),
  z.object({ action: z.literal('set_stage'), leadIds: z.array(uuid).min(1).max(500), stageId: uuid }),
  z.object({ action: z.literal('add_tag'), leadIds: z.array(uuid).min(1).max(500), tagId: uuid }),
  z.object({ action: z.literal('remove_tag'), leadIds: z.array(uuid).min(1).max(500), tagId: uuid }),
  z.object({ action: z.literal('delete'), leadIds: z.array(uuid).min(1).max(500) }),
]);
export type BulkLeadAction = z.infer<typeof bulkLeadActionSchema>;

export const duplicateQuerySchema = z
  .object({ email: z.string().trim().max(320).optional(), phone: z.string().trim().max(40).optional() })
  .refine((v) => !!(v.email || v.phone), { message: 'Provide an email or phone' });

export const noteSchema = z.object({ body: z.string().trim().min(1, 'Write something').max(10_000), pinned: z.boolean().optional() });
export const updateNoteSchema = noteSchema.partial().refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const createTaskSchema = z.object({
  leadId: uuid.nullable().optional(),
  title: z.string().trim().min(1, 'Enter a title').max(200),
  description: optionalText(2000),
  taskType: z.enum(TASK_TYPES).default('follow_up'),
  priority: z.enum(TASK_PRIORITIES).default('normal'),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  assignedTo: uuid.nullable().optional(),
});
export type CreateTaskInput = z.input<typeof createTaskSchema>;

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: optionalText(2000),
    taskType: z.enum(TASK_TYPES),
    priority: z.enum(TASK_PRIORITIES),
    status: z.enum(TASK_STATUSES),
    dueAt: z.iso.datetime({ offset: true }).nullable(),
    assignedTo: uuid.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const taskListQuerySchema = z.object({
  leadId: uuid.optional(),
  assignedTo: z.union([z.literal('me'), z.literal('any'), uuid]).default('me'),
  status: z.enum([...TASK_STATUSES, 'all']).default('open'),
  due: z.enum(['overdue', 'today', 'upcoming', 'any']).default('any'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const contactListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// --- Configuration ------------------------------------------------------------
export const createStageSchema = z.object({ key: keySchema, name: z.string().trim().min(1).max(60), color: colorSchema.default('#64748b'), kind: z.enum(STAGE_KINDS).default('open') });
export const updateStageSchema = z
  .object({ name: z.string().trim().min(1).max(60), color: colorSchema, kind: z.enum(STAGE_KINDS), isDefault: z.literal(true), archived: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const reorderSchema = z.object({ ids: z.array(uuid).min(1).max(100) });

export const createSourceSchema = z.object({ key: keySchema, name: z.string().trim().min(1).max(60) });
export const updateSourceSchema = z
  .object({ name: z.string().trim().min(1).max(60), archived: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const tagSchema = z.object({ name: z.string().trim().min(1).max(40), color: colorSchema.default('#6366f1') });
export const updateTagSchema = tagSchema.partial().refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const createCustomFieldSchema = z
  .object({
    key: keySchema,
    label: z.string().trim().min(1).max(60),
    fieldType: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
    required: z.boolean().default(false),
  })
  .refine((v) => !['select', 'multiselect'].includes(v.fieldType) || v.options.length > 0, {
    message: 'Add at least one option',
    path: ['options'],
  });
export const updateCustomFieldSchema = z
  .object({ label: z.string().trim().min(1).max(60), options: z.array(z.string().trim().min(1).max(80)).max(100), required: z.boolean(), archived: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const scoringRuleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  criterion: z.enum(SCORING_CRITERIA),
  params: z
    .object({
      values: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
      amount: z.number().min(0).optional(),
      count: z.number().int().min(1).max(1000).optional(),
    })
    .default({}),
  points: z.number().int().min(-100).max(100),
  active: z.boolean().default(true),
});
export const replaceScoringRulesSchema = z.object({ rules: z.array(scoringRuleSchema).max(50) });

// --- Import ------------------------------------------------------------------
/** One CSV row after column mapping (all values arrive as strings). */
export const importRowSchema = z.record(z.string().max(60), z.string().max(4000));

export const importLeadsSchema = z.object({
  fileName: z.string().trim().max(255).optional(),
  /** skip: leave existing contacts alone; update: fill in their latest lead; create_lead: add a new lead for them */
  duplicateMode: z.enum(['skip', 'update', 'create_lead']).default('skip'),
  rows: z.array(importRowSchema).min(1).max(1000),
});
export type ImportLeadsInput = z.input<typeof importLeadsSchema>;
