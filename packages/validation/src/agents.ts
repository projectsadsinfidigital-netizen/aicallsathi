import {
  AGENT_LANGUAGES,
  AGENT_TONES,
  QUESTION_TARGETS,
  QUESTION_TYPES,
  REQUIRED_INFO_KEYS,
  VOICE_PROVIDERS,
  type AgentConfig,
} from '@voxlead/shared-types';
import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
const languageCodes = AGENT_LANGUAGES.map((l) => l.code) as [AgentConfig['language'], ...AgentConfig['language'][]];

export const qualificationQuestionSchema = z
  .object({
    key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use lowercase letters, numbers and underscores'),
    question: text(300).min(1, 'Enter the question'),
    type: z.enum(QUESTION_TYPES).default('text'),
    options: z.array(text(80).min(1)).max(20).default([]),
    required: z.boolean().default(true),
    target: z.enum(QUESTION_TARGETS).nullable().default(null),
  })
  .refine((q) => q.type !== 'choice' || q.options.length >= 2, { message: 'Choice questions need at least 2 options', path: ['options'] });

/** Full agent configuration. Every field has a safe default, so partial drafts are valid. */
export const agentConfigSchema = z
  .object({
    language: z.enum(languageCodes).default('en-IN'),
    voice: z.object({ provider: z.enum(VOICE_PROVIDERS).default('mock'), voiceId: text(100).default('mock-female-warm') }).default({ provider: 'mock', voiceId: 'mock-female-warm' }),
    tone: z.enum(AGENT_TONES).default('friendly'),
    personality: text(500).default(''),
    greeting: text(500).default(''),
    systemInstructions: text(8000).default(''),
    objectives: z.array(text(200).min(1)).max(20).default([]),
    qualificationQuestions: z.array(qualificationQuestionSchema).max(30).default([]),
    requiredInformation: z.array(z.enum(REQUIRED_INFO_KEYS)).max(REQUIRED_INFO_KEYS.length).default([]),
    faqs: z.array(z.object({ question: text(300).min(1), answer: text(2000).min(1) })).max(100).default([]),
    closingMessage: text(500).default(''),
    maxCallDurationSeconds: z.number().int().min(60).max(1800).default(300),
    handoff: z
      .object({
        enabled: z.boolean().default(false),
        triggers: z.array(text(60).min(1)).max(30).default([]),
        message: text(300).default(''),
        transferNumber: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Use E.164 format, e.g. +919876543210').nullable().default(null),
      })
      .default({ enabled: false, triggers: [], message: '', transferNumber: null }),
    appointments: z
      .object({ enabled: z.boolean().default(false), durationMinutes: z.number().int().min(5).max(480).default(30), instructions: text(1000).default('') })
      .default({ enabled: false, durationMinutes: 30, instructions: '' }),
    disclosures: z
      .object({ aiDisclosure: text(300).default(''), recordingEnabled: z.boolean().default(false), recordingDisclosure: text(300).default('') })
      .default({ aiDisclosure: '', recordingEnabled: false, recordingDisclosure: '' }),
  })
  .superRefine((c, ctx) => {
    const keys = c.qualificationQuestions.map((q) => q.key);
    keys.forEach((k, i) => {
      if (keys.indexOf(k) !== i) ctx.addIssue({ code: 'custom', message: `Duplicate question key "${k}"`, path: ['qualificationQuestions', i, 'key'] });
    });
  });

/** Problems that block publishing (an agent may be saved as a draft with these). */
export function publishProblems(c: AgentConfig): string[] {
  const p: string[] = [];
  if (!c.greeting.trim()) p.push('Add a greeting.');
  if (!c.disclosures.aiDisclosure.trim()) p.push('Add an AI disclosure (callers must be told they are speaking with an AI).');
  if (c.disclosures.recordingEnabled && !c.disclosures.recordingDisclosure.trim()) p.push('Add a recording disclosure, or turn recording off.');
  if (!c.closingMessage.trim()) p.push('Add a closing message.');
  if (c.handoff.enabled && !c.handoff.message.trim()) p.push('Add a handoff message, or turn human handoff off.');
  if (c.voice.provider !== 'mock' && !c.voice.voiceId.trim()) p.push('Choose a voice.');
  return p;
}

export const createAgentSchema = z.object({
  name: text(80).min(1, 'Enter a name'),
  description: text(500).nullable().optional(),
  industry: text(60).nullable().optional(),
  purpose: text(500).nullable().optional(),
  /** Start from a template (see GET /agents/templates). */
  templateKey: text(60).optional(),
});

export const updateAgentSchema = z
  .object({
    name: text(80).min(1),
    description: text(500).nullable(),
    industry: text(60).nullable(),
    purpose: text(500).nullable(),
    config: agentConfigSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const publishAgentSchema = z.object({ changeNote: text(500).optional() });
export const rollbackAgentSchema = z.object({ version: z.number().int().min(1), changeNote: text(500).optional() });

export const knowledgeDocumentSchema = z.object({
  title: text(200).min(1, 'Enter a title'),
  content: z.string().trim().min(1, 'Add some content').max(50_000, 'Keep each document under 50,000 characters'),
});
export const updateKnowledgeDocumentSchema = knowledgeDocumentSchema
  .extend({ archived: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const startTestRunSchema = z.object({ target: z.enum(['draft', 'published']).default('draft') });
export const testMessageSchema = z.object({ text: z.string().trim().min(1).max(1000) });
export const applyTestRunSchema = z.object({ leadId: z.uuid() });
