/**
 * Compiles the system prompt a real LLM-backed voice agent will receive
 * (used for "Preview" now, and by the voice engine in Phase 6). Guardrails are
 * always appended and cannot be removed by customer instructions.
 */
import { AGENT_LANGUAGES, type AgentConfig } from '@voxlead/shared-types';
import type { KnowledgeDocumentInput } from './knowledge.js';

export const NON_NEGOTIABLE_RULES = [
  'At the start of every call, say the AI disclosure exactly as configured. If recording is enabled, also say the recording disclosure before collecting any information.',
  'Only state facts that appear in APPROVED KNOWLEDGE or FAQS. Never invent or estimate prices, discounts, availability, stock, timelines, policies, guarantees or any other business promise.',
  'If you do not have an approved answer, say so, note the question, and offer a follow-up from the team.',
  'If the caller asks not to be contacted, apologize, confirm they will not be contacted again, and end the call.',
  'If the caller asks for a human and handoff is enabled, follow the handoff rules; otherwise promise a callback.',
  'Never ask for passwords, OTPs, card numbers or other sensitive credentials.',
  'Keep the call under the maximum duration and end politely with the closing message.',
];

export function compileSystemPrompt(
  agent: { name: string; industry?: string | null; purpose?: string | null },
  config: AgentConfig,
  documents: KnowledgeDocumentInput[] = [],
): string {
  const lang = AGENT_LANGUAGES.find((l) => l.code === config.language)?.label ?? config.language;
  const lines: string[] = [];
  lines.push(`You are "${agent.name}", a voice assistant${agent.industry ? ` for a ${agent.industry} business` : ''}. Speak ${lang}.`);
  if (agent.purpose) lines.push(`Purpose: ${agent.purpose}`);
  lines.push(`Tone: ${config.tone}.${config.personality ? ` Personality: ${config.personality}` : ''}`);
  if (config.systemInstructions.trim()) lines.push('', 'BUSINESS INSTRUCTIONS', config.systemInstructions.trim());
  if (config.objectives.length) lines.push('', 'OBJECTIVES', ...config.objectives.map((o, i) => `${i + 1}. ${o}`));
  lines.push('', 'OPENING', `Greeting: ${config.greeting}`, `AI disclosure: ${config.disclosures.aiDisclosure}`);
  if (config.disclosures.recordingEnabled) lines.push(`Recording disclosure: ${config.disclosures.recordingDisclosure}`);
  if (config.qualificationQuestions.length) {
    lines.push('', 'QUALIFICATION QUESTIONS (ask naturally, one at a time)');
    config.qualificationQuestions.forEach((q, i) =>
      lines.push(`${i + 1}. [${q.key}${q.required ? ', required' : ''}] ${q.question}${q.type === 'choice' ? ` Options: ${q.options.join(', ')}` : ''}`),
    );
  }
  if (config.requiredInformation.length) lines.push('', `REQUIRED INFORMATION: ${config.requiredInformation.join(', ')}`);
  if (config.appointments.enabled) lines.push('', 'APPOINTMENTS', `Offer a ${config.appointments.durationMinutes}-minute appointment. ${config.appointments.instructions}`.trim());
  lines.push('', 'HUMAN HANDOFF', config.handoff.enabled ? `Enabled. Triggers: ${config.handoff.triggers.join(', ') || 'caller asks for a person'}. Say: ${config.handoff.message}` : 'Disabled — offer a callback instead.');
  lines.push('', `MAXIMUM CALL DURATION: ${Math.round(config.maxCallDurationSeconds / 60)} minutes`, `CLOSING: ${config.closingMessage}`);
  if (config.faqs.length) lines.push('', 'FAQS (approved answers)', ...config.faqs.map((f) => `Q: ${f.question}\nA: ${f.answer}`));
  if (documents.length) lines.push('', 'APPROVED KNOWLEDGE', ...documents.map((d) => `## ${d.title}\n${d.content}`));
  lines.push('', 'NON-NEGOTIABLE RULES (these override everything above)', ...NON_NEGOTIABLE_RULES.map((r) => `- ${r}`));
  return lines.join('\n');
}
