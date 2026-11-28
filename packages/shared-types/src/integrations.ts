/** Customer-owned Integration Manager (Phase 5). */
import type { IntegrationEnvironment } from './environment.js';

export type IntegrationCategory = 'ai_voice' | 'telephony' | 'messaging' | 'lead_source' | 'email' | 'other';
export type ProviderAccountStatus = 'pending' | 'connected' | 'error' | 'disconnected';

/** What a provider can do (as documented by the provider). VoxLead uses them from Phase 6 onward. */
export type ProviderCapability =
  | 'outbound_calls'
  | 'inbound_calls'
  | 'phone_numbers'
  | 'sms'
  | 'call_recording'
  | 'text_to_speech'
  | 'speech_to_text'
  | 'translation'
  | 'whatsapp_messages'
  | 'lead_forms'
  | 'email';

export interface ProviderField {
  key: string;
  label: string;
  /** Secret fields are encrypted server-side and never returned. */
  secret: boolean;
  required: boolean;
  placeholder?: string;
  help?: string;
  options?: Array<{ value: string; label: string }>;
}

export interface ProviderDefinitionDTO {
  key: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  /** 'available' now, or planned for a later phase. */
  availability: 'available' | 'planned';
  plannedPhase?: number;
  environments: IntegrationEnvironment[];
  fields: ProviderField[];
  capabilities: ProviderCapability[];
  /** Where the customer finds their own credentials. */
  credentialsHelp: string;
  docsUrl: string | null;
  supportsNumberSync: boolean;
  notes: string[];
}

export interface IntegrationCatalogDTO {
  providers: ProviderDefinitionDTO[];
  /** Highest environment this server allows (VOXLEAD_INTEGRATION_MODE). */
  maxEnvironment: IntegrationEnvironment;
  credentialsEncryptionReady: boolean;
  /** Public base URL providers use for webhooks (null when not configured). */
  publicApiUrl: string | null;
}

export interface PhoneNumberDTO {
  id: string;
  e164: string;
  friendlyName: string | null;
  voiceEnabled: boolean;
  smsEnabled: boolean;
  source: 'synced' | 'manual' | 'mock';
  syncedAt: string | null;
  /** Published agent answering inbound calls to this number (Phase 6). */
  inboundAgentId: string | null;
}

export interface IntegrationEventDTO {
  id: string;
  eventType: string;
  ok: boolean;
  message: string | null;
  createdAt: string;
}

export interface ProviderAccountDTO {
  id: string;
  provider: string;
  providerName: string;
  category: IntegrationCategory;
  displayName: string;
  environment: IntegrationEnvironment;
  accountOwnershipMode: 'customer_owned';
  status: ProviderAccountStatus;
  config: Record<string, string>;
  credentialHints: Record<string, string>;
  credentialsUpdatedAt: string | null;
  providerDetails: Record<string, unknown>;
  capabilities: ProviderCapability[];
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastError: string | null;
  phoneNumberCount: number;
  createdAt: string;
  disconnectedAt: string | null;
}

export interface ProviderAccountDetailDTO extends ProviderAccountDTO {
  phoneNumbers: PhoneNumberDTO[];
  events: IntegrationEventDTO[];
}

export interface ConnectionTestResultDTO {
  ok: boolean;
  message: string;
  account: ProviderAccountDetailDTO;
}
