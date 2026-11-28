import { CONDITION_FIELDS, CONDITION_OPS, CONSENT_CHANNELS, WORKFLOW_ACTIONS, type WorkflowStep } from '@voxlead/shared-types';
import { z } from 'zod';
import { isValidTimezone } from './common.js';

const uuid = z.uuid();
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const tz = z.string().trim().max(64).refine(isValidTimezone, { message: 'Unknown timezone' });

// ---------------------------------------------------------------- compliance
export const recordConsentSchema = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  purpose: z.string().trim().min(1).max(200),
  source: z.enum(['manual', 'import', 'web_form', 'api']).default('manual'),
  evidence: z.string().trim().min(5, 'Describe how consent was obtained').max(2000),
  policyVersion: z.string().trim().max(50).optional(),
});
export const withdrawConsentSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export const suppressionSchema = z.object({
  channel: z.enum(['all', ...CONSENT_CHANNELS]).default('all'),
  value: z.string().trim().min(3).max(320),
  reason: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------- campaigns
const campaignFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  agentId: uuid,
  providerAccountId: uuid,
  fromNumberId: uuid,
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  timezone: tz,
  windowStart: hhmm.default('09:00'),
  windowEnd: hhmm.default('21:00'),
  windowDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).default([1, 2, 3, 4, 5, 6]),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  retryDelayMinutes: z.number().int().min(15).max(10080).default(240),
  retryOn: z.array(z.enum(['no_answer', 'busy', 'failed'])).max(3).default(['no_answer', 'busy']),
  concurrency: z.number().int().min(1).max(20).default(1),
  startAt: z.iso.datetime({ offset: true }).nullable().optional(),
};
export const createCampaignSchema = z.object(campaignFields).refine((v) => v.windowEnd > v.windowStart, { message: 'The window must end after it starts', path: ['windowEnd'] });
export const updateCampaignSchema = z
  .object(campaignFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const addCampaignLeadsSchema = z
  .object({
    leadIds: z.array(uuid).max(5000).optional(),
    filter: z.object({ stageIds: z.array(uuid).max(20).optional(), tagId: uuid.optional(), assignedTo: uuid.optional() }).optional(),
  })
  .refine((v) => !!v.leadIds?.length || !!v.filter, { message: 'Choose leads or a filter' });
export const stopCampaignSchema = z.object({ reason: z.string().trim().max(300).optional() });

// ---------------------------------------------------------------- workflows
const condition = z.object({
  field: z.enum(CONDITION_FIELDS),
  op: z.enum(CONDITION_OPS),
  value: z.union([z.string().max(200), z.number(), z.boolean(), z.null()]).optional(),
});
export const workflowStepSchema: z.ZodType<WorkflowStep> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ id: z.string().min(1).max(40), type: z.literal('action'), action: z.enum(WORKFLOW_ACTIONS), params: z.record(z.string(), z.unknown()).default({}) }),
    z.object({ id: z.string().min(1).max(40), type: z.literal('delay'), minutes: z.number().int().min(1).max(60 * 24 * 30) }),
    z.object({
      id: z.string().min(1).max(40),
      type: z.literal('condition'),
      condition,
      then: z.array(workflowStepSchema).max(30),
      else: z.array(workflowStepSchema).max(30),
    }),
  ]),
) as z.ZodType<WorkflowStep>;
export const workflowDefinitionSchema = z.object({ steps: z.array(workflowStepSchema).max(50) });

export const createWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  triggerType: z.string().regex(/^[a-z_]+\.[a-z_]+$/),
  definition: workflowDefinitionSchema.default({ steps: [] }),
});
export const updateWorkflowSchema = z
  .object({ name: z.string().trim().min(1).max(120), description: z.string().trim().max(1000).nullable(), triggerType: z.string().regex(/^[a-z_]+\.[a-z_]+$/), definition: workflowDefinitionSchema })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

// ---------------------------------------------------------------- appointments
const dayRanges = z.array(z.tuple([hhmm, hhmm])).max(4);
export const workingHoursSchema = z.object({ '1': dayRanges, '2': dayRanges, '3': dayRanges, '4': dayRanges, '5': dayRanges, '6': dayRanges, '7': dayRanges });
export const calendarSchema = z.object({
  name: z.string().trim().min(1).max(120),
  ownerUserId: uuid.nullable().optional(),
  timezone: tz,
  workingHours: workingHoursSchema,
  slotMinutes: z.number().int().min(5).max(480).default(30),
  bufferMinutes: z.number().int().min(0).max(240).default(0),
  active: z.boolean().default(true),
});
export const updateCalendarSchema = calendarSchema.partial().refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const bookAppointmentSchema = z.object({
  calendarId: uuid,
  leadId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(2000).nullable().optional(),
  startsAt: z.iso.datetime({ offset: true }),
  durationMinutes: z.number().int().min(5).max(480).optional(),
});
export const rescheduleAppointmentSchema = z.object({ startsAt: z.iso.datetime({ offset: true }), durationMinutes: z.number().int().min(5).max(480).optional() });
export const cancelAppointmentSchema = z.object({ reason: z.string().trim().max(300).optional() });
export const appointmentStatusSchema = z.object({ status: z.enum(['completed', 'no_show']) });
export const slotsQuerySchema = z.object({ date: z.iso.date(), durationMinutes: z.coerce.number().int().min(5).max(480).optional() });
export const appointmentListQuerySchema = z.object({ from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(), calendarId: uuid.optional(), leadId: uuid.optional(), status: z.enum(['confirmed', 'canceled', 'completed', 'no_show']).optional() });
