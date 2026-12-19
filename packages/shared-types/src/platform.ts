/** Phase 10a — reports, support tickets, Superadmin console, developer console. */
import type { RoleKey } from './rbac.js';

// ------------------------------------------------------------------ reports
export interface ReportDTO {
  days: number;
  leads: {
    total: number;
    won: number;
    lost: number;
    bySource: Array<{ source: string; leads: number; won: number }>;
    byStage: Array<{ stage: string; kind: string; leads: number }>;
  };
  calls: {
    total: number;
    connected: number;
    totalMinutes: number;
    byStatus: Array<{ status: string; calls: number }>;
    byOutcome: Array<{ outcome: string; calls: number }>;
    byAgent: Array<{ agentId: string | null; name: string; calls: number; connected: number; avgSeconds: number }>;
  };
  campaigns: Array<{ id: string; name: string; status: string; leads: number; completed: number; attempts: number }>;
  messages: { byChannel: Array<{ channel: string; outbound: number; inbound: number; failed: number }> };
  appointments: { booked: number; cancelled: number };
}

// ------------------------------------------------------------------ support
export const SUPPORT_CATEGORIES = ['question', 'bug', 'billing', 'integration', 'feature_request', 'account'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
export const SUPPORT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number];
export const SUPPORT_STATUSES = ['open', 'pending', 'resolved', 'closed'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export interface SupportTicketDTO {
  id: string;
  number: number;
  organization: { id: string; name: string };
  subject: string;
  category: SupportCategory;
  priority: SupportPriority;
  status: SupportStatus;
  prioritySupport: boolean;
  createdBy: { id: string; name: string } | null;
  assignedTo: { id: string; name: string } | null;
  lastMessageAt: string;
  resolvedAt: string | null;
  createdAt: string;
}

export interface SupportMessageDTO {
  id: string;
  authorType: 'customer' | 'staff';
  /** Staff names are shown as "VoxLead Support" to customers. */
  authorName: string;
  body: string;
  internal: boolean;
  createdAt: string;
}

export interface SupportTicketDetailDTO extends SupportTicketDTO {
  messages: SupportMessageDTO[];
}

// ------------------------------------------------------------------ Superadmin
export interface PlatformStatsDTO {
  organizations: { total: number; active: number; suspended: number; createdLast30Days: number };
  users: { total: number; createdLast30Days: number };
  subscriptions: Array<{ state: string; count: number }>;
  plans: Array<{ plan: string; active: number }>;
  usageLast30Days: { calls: number; callMinutes: number; messages: number; leads: number; websiteLeads: number };
  support: { open: number; openPriority: number };
}

export interface SystemJobStatusDTO {
  runs: number;
  failures: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastDurationMs: number | null;
  lastError: string | null;
  lastResult: Record<string, number> | null;
}

export interface SystemStatusDTO {
  instance: {
    version: string | null;
    nodeEnv: string;
    nodeVersion: string;
    startedAt: string;
    uptimeSeconds: number;
    memory: { rssBytes: number; heapUsedBytes: number };
  };
  /** Since this API instance started (health probes excluded). */
  requests: {
    total: number;
    byClass: { '2xx': number; '3xx': number; '4xx': number; '5xx': number };
    rateLimited: number;
    latencyMs: { p50: number | null; p95: number | null; p99: number | null; samples: number };
  };
  recentErrors: Array<{ at: string; method: string; path: string; status: number; requestId: string }>;
  jobs: { scheduler: SystemJobStatusDTO; retention: SystemJobStatusDTO };
  database: { ok: boolean; latencyMs: number | null; sizeBytes: number | null; largestTables: Array<{ name: string; bytes: number; approxRows: number }> };
  backlog: {
    pendingAutomationEvents: number;
    staleAutomationEvents: number;
    overdueWorkflowExecutions: number;
    failedWorkflowExecutions24h: number;
    activeCalls: number;
    failedCalls24h: number;
    failedMessages24h: number;
  } | null;
  checks: Array<{ key: string; label: string; status: 'ok' | 'warn' | 'fail'; detail: string }>;
}

export interface AdminOrganizationDTO {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended' | 'deleted';
  countryCode: string | null;
  createdAt: string;
  suspendedAt: string | null;
  suspendedReason: string | null;
  plan: string | null;
  subscriptionStatus: string | null;
  members: number;
  leads: number;
}

export interface AdminOrganizationDetailDTO extends AdminOrganizationDTO {
  owner: { id: string; email: string; name: string | null } | null;
  memberList: Array<{ userId: string; email: string; name: string | null; role: RoleKey; status: string }>;
  usageLast30Days: { calls: number; callMinutes: number; messages: number; leads: number };
  integrations: Array<{ provider: string; environment: string; status: string }>;
  recentAudit: Array<{ action: string; actorEmail: string | null; createdAt: string }>;
}

export interface AdminUserDTO {
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
  isSuperadmin: boolean;
  organizations: Array<{ id: string; name: string; role: RoleKey; status: string }>;
}

// ------------------------------------------------------------------ platform settings (Superadmin)
export type SettingSource = 'env' | 'admin';

export interface PlatformSettingsDTO {
  /** Production server (NODE_ENV=production): the simulator and the simulated demo are not available. */
  production: boolean;
  /** False when CREDENTIALS_ENCRYPTION_KEY is missing: secrets cannot be stored. */
  encryptionReady: boolean;
  integrationMode: { value: 'mock' | 'sandbox' | 'live'; source: SettingSource; envDefault: 'mock' | 'sandbox' | 'live' };
  publicApiUrl: { value: string | null; source: SettingSource; envDefault: string | null };
  demoCall: {
    mode: 'simulated' | 'live';
    source: SettingSource;
    accountSid: string | null;
    /** Last 4 characters only; the token itself is never returned. */
    authTokenHint: string | null;
    fromNumber: string | null;
    verifyServiceSid: string | null;
    /** All fields present for live calls. */
    complete: boolean;
  };
  /** Staff test numbers for the live demo call (never visitors). */
  demoTesters: { numbers: string[]; ignoreHours: boolean; skipDailyLimits: boolean };
  /** Sarvam AI voice for live demo calls (VoxLead's own key). */
  demoVoice: {
    /** True when demo calls currently speak with Sarvam. */
    enabled: boolean;
    source: SettingSource;
    /** Last 4 characters only; the key itself is never returned. */
    apiKeyHint: string | null;
    speaker: string;
  };
  /** Who sends one-time SMS codes: MSG91 (AI Call Sathi's own account) when on, else Twilio Verify. */
  otpSms: {
    /** The sender in use right now. */
    provider: 'msg91' | 'twilio';
    source: SettingSource;
    enabled: boolean;
    /** Last 4 characters only; the key itself is never returned. */
    authKeyHint: string | null;
    templateId: string | null;
  };
  /** AI Call Sathi's own subscription billing (Razorpay / Stripe). Secrets: last 4 characters only. */
  billing: {
    mode: 'mock' | 'sandbox' | 'live';
    source: SettingSource;
    envDefault: 'mock' | 'sandbox' | 'live';
    razorpay: { source: SettingSource; keyId: string | null; keySecretHint: string | null; webhookSecretHint: string | null; active: boolean; webhookUrl: string | null };
    stripe: { source: SettingSource; secretKeyHint: string | null; webhookSecretHint: string | null; active: boolean; webhookUrl: string | null };
  };
  updatedAt: string | null;
}

export interface OtpTestResultDTO {
  ok: boolean;
  error?: string;
}

/** Sarvam Bulbul v3 voices: female first (the default is priya). */
export const SARVAM_FEMALE_SPEAKERS = ['priya', 'neha', 'pooja', 'simran', 'kavya', 'ishita', 'shreya', 'ritu', 'roopa', 'tanya', 'shruti', 'suhani', 'kavitha', 'rupali'] as const;
export const SARVAM_OTHER_SPEAKERS = [
  'aditya', 'ashutosh', 'rahul', 'rohan', 'amit', 'dev', 'ratan', 'varun', 'manan', 'sumit', 'kabir', 'aayan', 'shubh',
  'advait', 'anand', 'tarun', 'sunny', 'mani', 'gokul', 'vijay', 'mohit', 'rehan', 'soham',
] as const;
export const SARVAM_SPEAKERS = [...SARVAM_FEMALE_SPEAKERS, ...SARVAM_OTHER_SPEAKERS] as const;
export const SARVAM_DEFAULT_SPEAKER = 'priya';

export interface DemoVoiceTestResultDTO {
  ok: boolean;
  /** base64 WAV sample to play in the browser. */
  audio?: string;
  error?: string;
}

export interface DemoCallTestResultDTO {
  account: { ok: boolean; name?: string; type?: string; status?: string; error?: string };
  verify: { ok: boolean; name?: string; error?: string };
  /** kind: a number bought/claimed in Twilio, or your own phone verified as a caller ID. */
  fromNumber: { ok: boolean; kind?: 'twilio_number' | 'verified_caller_id' | 'unlisted'; error?: string };
}

// ------------------------------------------------------------------ developer console
export interface ApiRequestLogDTO {
  id: number;
  apiKey: { id: string; name: string; prefix: string } | null;
  requestId: string | null;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  createdAt: string;
}

export interface DeveloperOverviewDTO {
  docsUrl: string | null;
  publicApiBase: string;
  apiAccess: boolean;
  last24h: { requests: number; errors: number };
  integrationEvents: Array<{ id: string; accountName: string | null; eventType: string; ok: boolean; message: string | null; createdAt: string }>;
}
