/** Voice calls (Phase 6). */
import type { ConversationExtraction, TranscriptTurn } from './agents.js';
import type { IntegrationEnvironment } from './environment.js';

export const CALL_STATUSES = ['queued', 'initiated', 'ringing', 'in_progress', 'completed', 'busy', 'no_answer', 'failed', 'canceled'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];
export const TERMINAL_CALL_STATUSES: CallStatus[] = ['completed', 'busy', 'no_answer', 'failed', 'canceled'];

export type CallDisposition =
  | 'interested'
  | 'not_interested'
  | 'callback'
  | 'do_not_contact'
  | 'handoff'
  | 'information_request'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'canceled'
  | 'completed';

/** Agent languages that work on each calling provider (verified against provider docs). */
export const CALL_LANGUAGES_BY_PROVIDER: Record<string, string[]> = {
  mock: ['en-IN', 'hi-IN', 'mr-IN', 'ta-IN', 'te-IN', 'kn-IN', 'bn-IN', 'gu-IN', 'en-US', 'en-GB'],
  twilio: ['en-IN', 'en-US', 'en-GB'],
  // Exotel carries the audio; speech is handled by Sarvam (Indian languages).
  exotel: ['en-IN', 'hi-IN', 'mr-IN', 'ta-IN', 'te-IN', 'kn-IN', 'bn-IN', 'gu-IN'],
};

export interface CallSummaryDTO {
  id: string;
  direction: 'outbound' | 'inbound';
  status: CallStatus;
  disposition: CallDisposition | null;
  environment: IntegrationEnvironment;
  provider: string;
  lead: { id: string; name: string } | null;
  agent: { id: string; name: string } | null;
  fromNumber: string | null;
  toNumber: string | null;
  durationSeconds: number | null;
  summary: string | null;
  createdAt: string;
  endedAt: string | null;
}

export interface CallEventDTO {
  id: string;
  source: 'provider' | 'system' | 'user' | 'simulator';
  eventType: string;
  status: string | null;
  createdAt: string;
}

export interface CallDTO extends CallSummaryDTO {
  agentVersion: number | null;
  providerAccountId: string | null;
  providerCallId: string | null;
  accountOwnershipMode: 'customer_owned';
  consentReference: string;
  transcript: TranscriptTurn[];
  extraction: ConversationExtraction | null;
  recordingRef: string | null;
  failureReason: string | null;
  startedAt: string | null;
  answeredAt: string | null;
  initiatedBy: { id: string; name: string | null; email: string } | null;
  events: CallEventDTO[];
}

export interface CallPageDTO {
  items: CallSummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
}
