/** CRM vocabulary. Must match supabase/migrations/20261127000500_crm.sql. */

export const STAGE_KINDS = ['open', 'won', 'lost', 'dnc'] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export const PURCHASE_TIMELINES = ['immediate', 'within_1_month', 'within_3_months', 'within_6_months', 'later', 'unknown'] as const;
export type PurchaseTimeline = (typeof PURCHASE_TIMELINES)[number];
export const PURCHASE_TIMELINE_LABELS: Record<PurchaseTimeline, string> = {
  immediate: 'Immediately',
  within_1_month: 'Within 1 month',
  within_3_months: 'Within 3 months',
  within_6_months: 'Within 6 months',
  later: 'Later',
  unknown: 'Unknown',
};

export const CALL_OUTCOMES = ['interested', 'not_interested', 'callback_requested', 'no_answer', 'busy', 'wrong_number', 'voicemail'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
export const CALL_OUTCOME_LABELS: Record<CallOutcome, string> = {
  interested: 'Interested',
  not_interested: 'Not interested',
  callback_requested: 'Callback requested',
  no_answer: 'No answer',
  busy: 'Busy',
  wrong_number: 'Wrong number',
  voicemail: 'Voicemail',
};

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'select', 'multiselect', 'url', 'email', 'phone'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const SCORING_CRITERIA = [
  'stage_in',
  'has_requirements',
  'budget_at_least',
  'has_location',
  'location_in',
  'timeline_in',
  'engagement_at_least',
  'call_outcome_in',
  'appointment_interest',
  'source_in',
  'tag_in',
] as const;
export type ScoringCriterion = (typeof SCORING_CRITERIA)[number];
export const SCORING_CRITERION_LABELS: Record<ScoringCriterion, string> = {
  stage_in: 'Stage is one of',
  has_requirements: 'Requirements captured',
  budget_at_least: 'Budget at least',
  has_location: 'Location known',
  location_in: 'Location contains',
  timeline_in: 'Purchase timeline is',
  engagement_at_least: 'Interactions at least',
  call_outcome_in: 'Last call outcome is',
  appointment_interest: 'Wants an appointment',
  source_in: 'Source is one of',
  tag_in: 'Has tag',
};

export const TASK_TYPES = ['follow_up', 'call', 'meeting', 'email', 'other'] as const;
export type TaskType = (typeof TASK_TYPES)[number];
export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_STATUSES = ['open', 'done', 'canceled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const LEAD_SORTS = ['created_desc', 'created_asc', 'updated_desc', 'score_desc', 'follow_up_asc', 'name_asc'] as const;
export type LeadSort = (typeof LEAD_SORTS)[number];

export interface StageDTO {
  id: string;
  key: string;
  name: string;
  color: string;
  kind: StageKind;
  position: number;
  isDefault: boolean;
  archived: boolean;
}
export interface SourceDTO {
  id: string;
  key: string;
  name: string;
  archived: boolean;
}
export interface TagDTO {
  id: string;
  name: string;
  color: string;
}
export interface CustomFieldDTO {
  id: string;
  key: string;
  label: string;
  fieldType: CustomFieldType;
  options: string[];
  required: boolean;
  position: number;
  archived: boolean;
}
export interface ScoringRuleDTO {
  id: string;
  name: string;
  criterion: ScoringCriterion;
  params: { values?: string[]; amount?: number; count?: number };
  points: number;
  active: boolean;
  position: number;
}
export interface CrmConfigDTO {
  stages: StageDTO[];
  sources: SourceDTO[];
  tags: TagDTO[];
  customFields: CustomFieldDTO[];
  scoringRules: ScoringRuleDTO[];
}

export interface PersonRef {
  id: string;
  name: string | null;
  email: string;
}

export interface ContactDTO {
  id: string;
  firstName: string | null;
  lastName: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  jobTitle: string | null;
  city: string | null;
  region: string | null;
  countryCode: string | null;
  doNotContact: boolean;
  doNotContactReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadListItemDTO {
  id: string;
  title: string | null;
  contact: Pick<ContactDTO, 'id' | 'name' | 'email' | 'phone' | 'company' | 'doNotContact'>;
  stage: Pick<StageDTO, 'id' | 'key' | 'name' | 'color' | 'kind'>;
  source: Pick<SourceDTO, 'id' | 'key' | 'name'> | null;
  assignee: PersonRef | null;
  score: number;
  tags: TagDTO[];
  nextFollowUpAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadDTO extends LeadListItemDTO {
  contact: ContactDTO;
  scoreBreakdown: Array<{ ruleId: string; name: string; points: number }>;
  requirements: string | null;
  budgetAmount: number | null;
  budgetCurrency: string | null;
  location: string | null;
  purchaseTimeline: PurchaseTimeline;
  appointmentInterest: boolean;
  lastCallOutcome: CallOutcome | null;
  engagementCount: number;
  utm: { source: string | null; medium: string | null; campaign: string | null; term: string | null; content: string | null };
  referrerUrl: string | null;
  landingPageUrl: string | null;
  convertedAt: string | null;
  lostReason: string | null;
  customValues: Record<string, unknown>;
  createdBy: string | null;
}

export interface LeadPageDTO {
  items: LeadListItemDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export interface NoteDTO {
  id: string;
  leadId: string;
  body: string;
  pinned: boolean;
  author: PersonRef | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskDTO {
  id: string;
  leadId: string | null;
  leadTitle: string | null;
  title: string;
  description: string | null;
  taskType: TaskType;
  priority: TaskPriority;
  status: TaskStatus;
  dueAt: string | null;
  assignee: PersonRef | null;
  completedAt: string | null;
  createdAt: string;
}

export interface ActivityDTO {
  id: string;
  activityType: string;
  actor: PersonRef | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PipelineDTO {
  stages: Array<StageDTO & { count: number; leads: LeadListItemDTO[] }>;
}

export interface DuplicateMatchDTO {
  contact: Pick<ContactDTO, 'id' | 'name' | 'email' | 'phone' | 'company'>;
  leads: Array<{ id: string; title: string | null; stageName: string }>;
}

export interface ImportResultDTO {
  importId: string;
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
}

/** Columns accepted by CSV import (and produced by export). */
export const LEAD_CSV_COLUMNS = [
  'first_name',
  'last_name',
  'email',
  'phone',
  'company',
  'job_title',
  'city',
  'region',
  'country_code',
  'title',
  'stage',
  'source',
  'tags',
  'requirements',
  'budget_amount',
  'budget_currency',
  'location',
  'purchase_timeline',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
] as const;
export type LeadCsvColumn = (typeof LEAD_CSV_COLUMNS)[number];

export function contactDisplayName(c: { firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null; company?: string | null }): string {
  const name = [c.firstName, c.lastName].filter(Boolean).join(' ').trim();
  return name || c.email || c.phone || c.company || 'Unnamed contact';
}
