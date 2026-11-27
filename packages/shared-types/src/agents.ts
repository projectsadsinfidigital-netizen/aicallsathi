/** AI Agent Studio vocabulary (Phase 4). */

export const AGENT_LANGUAGES = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
] as const;
export type AgentLanguage = (typeof AGENT_LANGUAGES)[number]['code'];

/**
 * Voice providers. Only `mock` works in Phase 4. Real providers are connected
 * with the customer's own account in the Integration Manager (Phase 5); their
 * voice lists then come from the provider. Voice ids are stored as given.
 */
export const VOICE_PROVIDERS = ['mock', 'sarvam', 'other'] as const;
export type VoiceProvider = (typeof VOICE_PROVIDERS)[number];
export const MOCK_VOICES = [
  { id: 'mock-female-warm', label: 'Simulated female (warm)' },
  { id: 'mock-male-calm', label: 'Simulated male (calm)' },
  { id: 'mock-neutral', label: 'Simulated neutral' },
] as const;

export const AGENT_TONES = ['friendly', 'professional', 'empathetic', 'energetic', 'calm'] as const;
export type AgentTone = (typeof AGENT_TONES)[number];

export const QUESTION_TYPES = ['text', 'number', 'yes_no', 'choice'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** CRM fields a qualification answer can fill in. */
export const QUESTION_TARGETS = ['budget', 'location', 'requirements', 'timeline', 'appointment_interest', 'name', 'email'] as const;
export type QuestionTarget = (typeof QUESTION_TARGETS)[number];

export const REQUIRED_INFO_KEYS = ['name', 'phone', 'email', 'budget', 'location', 'timeline', 'requirements'] as const;
export type RequiredInfoKey = (typeof REQUIRED_INFO_KEYS)[number];

export interface QualificationQuestion {
  key: string;
  question: string;
  type: QuestionType;
  options: string[];
  required: boolean;
  target: QuestionTarget | null;
}

export interface AgentFaq {
  question: string;
  answer: string;
}

export interface AgentConfig {
  language: AgentLanguage;
  voice: { provider: VoiceProvider; voiceId: string };
  tone: AgentTone;
  personality: string;
  greeting: string;
  systemInstructions: string;
  objectives: string[];
  qualificationQuestions: QualificationQuestion[];
  requiredInformation: RequiredInfoKey[];
  faqs: AgentFaq[];
  closingMessage: string;
  maxCallDurationSeconds: number;
  handoff: { enabled: boolean; triggers: string[]; message: string; transferNumber: string | null };
  appointments: { enabled: boolean; durationMinutes: number; instructions: string };
  disclosures: { aiDisclosure: string; recordingEnabled: boolean; recordingDisclosure: string };
}

export type AgentStatus = 'draft' | 'published' | 'archived';

export interface AgentSummaryDTO {
  id: string;
  name: string;
  description: string | null;
  industry: string | null;
  purpose: string | null;
  status: AgentStatus;
  templateKey: string | null;
  currentVersion: number | null;
  hasUnpublishedChanges: boolean;
  updatedAt: string;
  createdAt: string;
}

export interface AgentDTO extends AgentSummaryDTO {
  draftConfig: AgentConfig;
  publishedConfig: AgentConfig | null;
  knowledgeCount: number;
}

export interface AgentVersionDTO {
  id: string;
  version: number;
  changeNote: string | null;
  rolledBackFrom: number | null;
  publishedBy: { id: string; name: string | null; email: string } | null;
  publishedAt: string;
  config: AgentConfig;
}

export interface KnowledgeDocumentDTO {
  id: string;
  title: string;
  content: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTemplateDTO {
  key: string;
  name: string;
  industry: string;
  description: string;
  purpose: string;
  config: AgentConfig;
}

export type TranscriptRole = 'agent' | 'caller' | 'system';
export interface TranscriptTurn {
  role: TranscriptRole;
  text: string;
  at: string;
  /** Why the engine said this (e.g. "faq", "knowledge", "guardrail", "question:budget"). */
  basis?: string;
}

export type LeadTemperature = 'hot' | 'warm' | 'cold';
export type NextAction =
  | 'book_appointment'
  | 'schedule_callback'
  | 'human_handoff'
  | 'send_information'
  | 'nurture'
  | 'close_lost'
  | 'do_not_contact';

/** Structured information extracted from a conversation. */
export interface ConversationExtraction {
  intent: 'interested' | 'not_interested' | 'information_request' | 'callback' | 'support' | 'do_not_contact' | 'unknown';
  budget: { amount: number; currency: string | null; raw: string } | null;
  location: string | null;
  requirements: string | null;
  timeline: 'immediate' | 'within_1_month' | 'within_3_months' | 'within_6_months' | 'later' | 'unknown';
  objections: string[];
  appointmentInterest: boolean | null;
  qualificationAnswers: Record<string, string | number | boolean>;
  callbackTime: string | null;
  nextAction: NextAction;
  leadTemperature: LeadTemperature;
  summary: string;
  /** Caller questions the agent could not answer from approved knowledge. */
  unansweredQuestions: string[];
  handoffRequested: boolean;
}

export interface TestRunDTO {
  id: string;
  agentId: string;
  version: number | null;
  engine: 'mock';
  status: 'active' | 'completed';
  transcript: TranscriptTurn[];
  extraction: ConversationExtraction;
  appliedLeadId: string | null;
  createdAt: string;
  endedAt: string | null;
}
