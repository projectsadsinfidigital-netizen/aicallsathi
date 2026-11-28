import { CALL_STATUSES } from '@voxlead/shared-types';
import { z } from 'zod';

export const startCallSchema = z.object({
  leadId: z.uuid(),
  agentId: z.uuid(),
  providerAccountId: z.uuid(),
  fromNumberId: z.uuid(),
  /** The caller confirms the contact agreed to be called (recorded as the consent reference). */
  consentConfirmed: z.literal(true, { error: 'Confirm that this contact has agreed to be called.' }),
});
export type StartCallInput = z.input<typeof startCallSchema>;

export const callListQuerySchema = z.object({
  leadId: z.uuid().optional(),
  agentId: z.uuid().optional(),
  status: z.enum([...CALL_STATUSES, 'active', 'ended']).optional(),
  hasTranscript: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Simulator only: what the person being called says. */
export const simulateSpeechSchema = z.object({ text: z.string().trim().min(1).max(1000) });
export const simulateEndSchema = z.object({ outcome: z.enum(['completed', 'no_answer', 'busy', 'failed']).default('completed') });

export const setInboundAgentSchema = z.object({ inboundAgentId: z.uuid().nullable() });
