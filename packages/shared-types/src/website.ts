/** Phase 9 — website integration (domain verification, widget, forms, chatbot, analytics). */
import type { ConsentChannel } from './automation.js';
import type { TranscriptTurn } from './agents.js';

export const WEBSITE_VERIFICATION_METHODS = ['dns_txt', 'html_file', 'simulated'] as const;
export type WebsiteVerificationMethod = (typeof WEBSITE_VERIFICATION_METHODS)[number];

export const FORM_FIELD_TYPES = ['text', 'email', 'phone', 'textarea', 'select', 'checkbox'] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** Contact / lead property a form answer fills. 'none' keeps the answer in the lead's requirements. */
export const FORM_FIELD_MAPS = ['none', 'fullName', 'firstName', 'lastName', 'email', 'phone', 'company', 'city', 'requirements'] as const;
export type FormFieldMap = (typeof FORM_FIELD_MAPS)[number];

export interface FormFieldDef {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options: string[];
  maps: FormFieldMap;
}

export interface WebsiteConsentConfig {
  enabled: boolean;
  channels: ConsentChannel[];
  /** The exact wording shown next to the checkbox (stored as consent evidence). */
  text: string;
  policyVersion?: string | null;
}

export interface WebsiteFormDTO {
  id: string;
  websiteId: string;
  name: string;
  fields: FormFieldDef[];
  submitLabel: string;
  successMessage: string;
  consent: WebsiteConsentConfig;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface WebsiteDTO {
  id: string;
  name: string;
  domain: string;
  allowSubdomains: boolean;
  siteKey: string;
  status: 'active' | 'disabled';
  verified: boolean;
  verifiedAt: string | null;
  verificationMethod: WebsiteVerificationMethod | null;
  lastCheckAt: string | null;
  lastCheckError: string | null;
  analyticsEnabled: boolean;
  chatbot: { enabled: boolean; agentId: string | null; title: string; color: string; consent: WebsiteConsentConfig };
  createdAt: string;
  updatedAt: string;
}

/** Dashboard detail: the website plus setup instructions and its forms. */
export interface WebsiteDetailDTO extends WebsiteDTO {
  forms: WebsiteFormDTO[];
  embedSnippet: string;
  verification: {
    dnsRecordName: string;
    dnsRecordValue: string;
    fileUrl: string;
    fileContent: string;
    /** Only in mock integration mode, for reserved test domains (localhost, *.test, *.example). */
    simulationAllowed: boolean;
  };
}

export interface WebsiteVerifyResultDTO {
  verified: boolean;
  method: WebsiteVerificationMethod | null;
  error: string | null;
  website: WebsiteDTO;
}

export interface WebsiteSubmissionDTO {
  id: string;
  formId: string;
  formName: string;
  status: 'created' | 'duplicate' | 'failed' | 'spam';
  leadId: string | null;
  consentGiven: boolean;
  data: Record<string, string>;
  pageUrl: string | null;
  error: string | null;
  receivedAt: string;
}

export interface WebsiteChatDTO {
  id: string;
  status: 'active' | 'completed';
  leadId: string | null;
  messageCount: number;
  pageUrl: string | null;
  transcript: TranscriptTurn[];
  createdAt: string;
  endedAt: string | null;
}

export interface WebsiteAnalyticsDTO {
  days: number;
  totals: { pageViews: number; visitors: number; formViews: number; formSubmissions: number; chats: number; chatLeads: number; leads: number; conversionRate: number };
  daily: Array<{ date: string; pageViews: number; visitors: number; leads: number }>;
  topPages: Array<{ path: string; views: number }>;
  topReferrers: Array<{ host: string; visits: number }>;
  utmSources: Array<{ source: string; visits: number; leads: number }>;
  forms: Array<{ formId: string; name: string; views: number; submissions: number }>;
}

/** What the widget receives (public; no secrets, no internal ids except form ids). */
export interface WidgetConfigDTO {
  analytics: boolean;
  chatbot: { enabled: boolean; title: string; color: string; consent: WebsiteConsentConfig } | null;
  forms: Array<Pick<WebsiteFormDTO, 'id' | 'name' | 'fields' | 'submitLabel' | 'successMessage' | 'consent'>>;
}
