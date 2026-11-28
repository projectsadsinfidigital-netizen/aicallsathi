/** Phase 7: compliance, campaigns, workflows and appointments. */

export const CONSENT_CHANNELS = ['voice', 'whatsapp', 'sms', 'email'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export interface ConsentRecordDTO {
  id: string;
  contactId: string;
  channel: ConsentChannel;
  purpose: string;
  source: string;
  evidence: string;
  policyVersion: string | null;
  capturedBy: string | null;
  grantedAt: string;
  withdrawnAt: string | null;
  withdrawnReason: string | null;
}

export interface SuppressionEntryDTO {
  id: string;
  channel: 'all' | ConsentChannel;
  value: string;
  reason: string | null;
  createdAt: string;
}

/** Result of the pre-communication guard (all checks are evaluated and reported). */
export interface ComplianceCheckDTO {
  allowed: boolean;
  reasons: string[];
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
}

/**
 * Suggested default calling windows (local time) by country. Starting points
 * only — VoxLead does not provide legal advice; customers must confirm the rules
 * that apply to them (e.g. TRAI/TCCCPR in India, TCPA in the US, PECR in the UK).
 */
export const SUGGESTED_CALLING_WINDOWS: Record<string, { start: string; end: string; note: string }> = {
  IN: { start: '09:00', end: '21:00', note: 'Commonly cited window for commercial calls in India (TRAI/TCCCPR). Respect DND registrations.' },
  US: { start: '08:00', end: '21:00', note: 'TCPA restricts telemarketing calls outside 8am–9pm local time.' },
  GB: { start: '09:00', end: '20:00', note: 'Check PECR and TPS screening before calling.' },
  AU: { start: '09:00', end: '20:00', note: 'Do Not Call Register and telemarketing standard apply.' },
};

export type CampaignStatus = 'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'stopped';
export type CampaignLeadStatus = 'pending' | 'in_progress' | 'retry_wait' | 'completed' | 'failed' | 'skipped' | 'stopped';

export interface CampaignDTO {
  id: string;
  name: string;
  description: string | null;
  agent: { id: string; name: string } | null;
  providerAccountId: string;
  fromNumber: { id: string; e164: string } | null;
  environment: string | null;
  countryCode: string;
  timezone: string;
  windowStart: string;
  windowEnd: string;
  windowDays: number[];
  maxAttempts: number;
  retryDelayMinutes: number;
  retryOn: Array<'no_answer' | 'busy' | 'failed'>;
  concurrency: number;
  status: CampaignStatus;
  startAt: string | null;
  startedAt: string | null;
  stoppedAt: string | null;
  stopReason: string | null;
  stats: Record<CampaignLeadStatus, number> & { total: number; calls: number };
  createdAt: string;
}

export interface CampaignLeadDTO {
  id: string;
  leadId: string;
  leadName: string;
  phone: string | null;
  status: CampaignLeadStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastCallId: string | null;
  lastOutcome: string | null;
  skipReasons: string[];
}

// ---------------------------------------------------------------- workflows
export const WORKFLOW_TRIGGERS = [
  { type: 'lead.created', label: 'New lead', available: true },
  { type: 'lead.updated', label: 'Lead updated', available: true },
  { type: 'lead.stage_changed', label: 'Pipeline stage changed', available: true },
  { type: 'lead.qualified', label: 'Lead qualified', available: true },
  { type: 'call.completed', label: 'Call completed', available: true },
  { type: 'call.missed', label: 'Missed call (no answer / busy)', available: true },
  { type: 'call.failed', label: 'Failed call', available: true },
  { type: 'appointment.created', label: 'Appointment created', available: true },
  { type: 'appointment.canceled', label: 'Appointment cancelled', available: true },
  { type: 'webhook.received', label: 'External webhook', available: true },
  { type: 'whatsapp.received', label: 'WhatsApp message received', available: true },
  { type: 'sms.received', label: 'SMS received', available: true },
  { type: 'website.form_submitted', label: 'Website form submitted (Phase 9)', available: false },
  { type: 'website.chatbot_lead', label: 'Website chatbot lead (Phase 9)', available: false },
] as const;

export const WORKFLOW_ACTIONS = [
  'create_lead',
  'update_lead',
  'assign',
  'add_tag',
  'remove_tag',
  'set_stage',
  'create_task',
  'notify',
  'call',
  'create_appointment',
  'webhook',
  'send_whatsapp',
  'send_sms',
  'send_email',
] as const;
/** Actions that contact the lead (run between transactions, re-checked for consent at run time). */
export const COMMUNICATION_ACTIONS = ['call', 'send_whatsapp', 'send_sms', 'send_email'] as const;
export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];

export const CONDITION_FIELDS = ['stage', 'score', 'source', 'tag', 'assigned', 'location', 'purchase_timeline', 'appointment_interest', 'last_call_outcome', 'event.status'] as const;
export const CONDITION_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'is_set', 'not_set'] as const;

export interface WorkflowCondition {
  field: (typeof CONDITION_FIELDS)[number];
  op: (typeof CONDITION_OPS)[number];
  value?: string | number | boolean | null;
}

export type WorkflowStep =
  | { id: string; type: 'action'; action: WorkflowAction; params: Record<string, unknown> }
  | { id: string; type: 'delay'; minutes: number }
  | { id: string; type: 'condition'; condition: WorkflowCondition; then: WorkflowStep[]; else: WorkflowStep[] };

export interface WorkflowDefinition {
  steps: WorkflowStep[];
}

export interface WorkflowDTO {
  id: string;
  name: string;
  description: string | null;
  status: 'draft' | 'active' | 'paused' | 'archived';
  triggerType: string;
  draftDefinition: WorkflowDefinition;
  currentVersion: number | null;
  hasUnpublishedChanges: boolean;
  webhookUrl: string | null;
  stats: { runs: number; failed: number; lastRunAt: string | null };
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowExecutionDTO {
  id: string;
  version: number;
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'canceled';
  leadId: string | null;
  eventType: string | null;
  resumeAt: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  logs: Array<{ stepId: string | null; stepType: string; status: string; message: string | null; createdAt: string }>;
}

// ---------------------------------------------------------------- appointments
export type WorkingHours = Record<'1' | '2' | '3' | '4' | '5' | '6' | '7', Array<[string, string]>>;

export interface CalendarDTO {
  id: string;
  name: string;
  owner: { id: string; name: string | null; email: string } | null;
  timezone: string;
  workingHours: WorkingHours;
  slotMinutes: number;
  bufferMinutes: number;
  active: boolean;
}

export interface AppointmentDTO {
  id: string;
  calendarId: string;
  calendarName: string;
  lead: { id: string; name: string } | null;
  title: string;
  notes: string | null;
  startsAt: string;
  endsAt: string;
  status: 'confirmed' | 'canceled' | 'completed' | 'no_show';
  source: 'manual' | 'ai_call' | 'workflow';
  rescheduledFrom: string | null;
  cancelReason: string | null;
  createdAt: string;
}
