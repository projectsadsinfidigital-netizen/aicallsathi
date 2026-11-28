/** Phase 8: messaging (WhatsApp, SMS, email), lead forms and the public API. */

export const MESSAGE_CHANNELS = ['whatsapp', 'sms', 'email'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];
export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'received';

/** Placeholders usable in SMS/email texts and to fill WhatsApp template parameters. */
export const MESSAGE_PLACEHOLDERS = ['first_name', 'last_name', 'name', 'company'] as const;

export interface ConversationDTO {
  id: string;
  channel: MessageChannel;
  providerAccountId: string;
  providerName: string;
  environment: string;
  address: string;
  contact: { id: string; name: string };
  leadId: string | null;
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  /** WhatsApp: free-form replies are allowed until this time (24 h after the contact's last message). */
  replyWindowEndsAt: string | null;
  unreadCount: number;
  lastMessage: { body: string | null; direction: 'inbound' | 'outbound'; status: MessageStatus } | null;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  direction: 'inbound' | 'outbound';
  channel: MessageChannel;
  status: MessageStatus;
  body: string | null;
  subject: string | null;
  templateName: string | null;
  error: string | null;
  sentBy: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
}

export interface MessageTemplateDTO {
  id: string;
  channel: MessageChannel;
  name: string;
  language: string | null;
  category: string | null;
  subject: string | null;
  body: string;
  variables: string[];
  origin: 'local' | 'synced';
  providerAccountId: string | null;
  createdAt: string;
}

/** Connected accounts that can send each channel (no credentials). */
export interface MessagingSenderDTO {
  accountId: string;
  accountName: string;
  provider: string;
  environment: string;
  /** SMS: the account's SMS-enabled numbers. */
  numbers: Array<{ id: string; e164: string }>;
}
export type MessagingOptionsDTO = Record<MessageChannel, MessagingSenderDTO[]>;

export interface SendMessageResultDTO {
  message: MessageDTO;
  conversationId: string;
}

export interface LeadFormSubmissionDTO {
  id: string;
  provider: string;
  externalId: string;
  formId: string | null;
  isTest: boolean;
  status: 'created' | 'duplicate' | 'failed';
  leadId: string | null;
  error: string | null;
  receivedAt: string;
}

export const API_KEY_SCOPES = ['leads:read', 'leads:write'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export interface ApiKeyDTO {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** Returned once on creation; the full key is never shown again. */
export interface CreatedApiKeyDTO extends ApiKeyDTO {
  key: string;
}

/** Public API lead representation. */
export interface PublicLeadDTO {
  id: string;
  title: string | null;
  stage: string;
  source: string | null;
  score: number;
  contact: { firstName: string | null; lastName: string | null; email: string | null; phone: string | null; company: string | null };
  createdAt: string;
  updatedAt: string;
}
