import { CONSENT_CHANNELS, FORM_FIELD_MAPS, FORM_FIELD_TYPES } from '@voxlead/shared-types';
import { z } from 'zod';

const uuid = z.uuid();
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/** Reserved names (RFC 2606 / 6761) that never resolve publicly: usable only in mock mode. */
export function isReservedTestDomain(domain: string): boolean {
  return domain === 'localhost' || /\.(localhost|test|example|invalid)$/.test(domain);
}

/**
 * "https://www.Example.com/contact" → "example.com". Returns null for IP addresses,
 * single-label names (other than localhost) and anything that is not a host name.
 */
export function normalizeDomain(input: string): string | null {
  let host = input.trim().toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0] ?? '';
  host = host.replace(/^[^@]*@/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  if (host.startsWith('www.')) host = host.slice(4);
  if (!host || host.length > 253) return null;
  if (/^\d+(\.\d+){3}$/.test(host) || host.includes(':') || host.startsWith('[')) return null;
  const labels = host.split('.');
  if (labels.some((l) => !l || l.length > 63 || !LABEL.test(l))) return null;
  if (labels.length < 2 && host !== 'localhost') return null;
  return host;
}

const domainSchema = z
  .string()
  .max(300)
  .transform((v, ctx) => {
    const d = normalizeDomain(v);
    if (!d) {
      ctx.addIssue({ code: 'custom', message: 'Enter a domain such as example.com' });
      return z.NEVER;
    }
    return d;
  });

export const websiteConsentSchema = z
  .object({
    enabled: z.boolean().default(false),
    channels: z.array(z.enum(CONSENT_CHANNELS)).max(CONSENT_CHANNELS.length).default([]),
    text: z.string().trim().max(1000).default(''),
    policyVersion: z.string().trim().max(50).nullish(),
  })
  .refine((c) => !c.enabled || (c.channels.length > 0 && c.text.length >= 10), { message: 'Consent needs at least one channel and the exact wording shown to visitors', path: ['text'] });

const chatbotSchema = z.object({
  enabled: z.boolean(),
  agentId: uuid.nullable(),
  title: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour such as #2563eb'),
  consent: websiteConsentSchema,
});

export const createWebsiteSchema = z.object({
  name: z.string().trim().min(1).max(120),
  domain: domainSchema,
  allowSubdomains: z.boolean().default(false),
});

export const updateWebsiteSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    allowSubdomains: z.boolean(),
    status: z.enum(['active', 'disabled']),
    analyticsEnabled: z.boolean(),
    chatbot: chatbotSchema.partial(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const verifyWebsiteSchema = z.object({ method: z.enum(['dns_txt', 'html_file', 'simulated']) });

export const formFieldSchema = z
  .object({
    key: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and _'),
    label: z.string().trim().min(1).max(120),
    type: z.enum(FORM_FIELD_TYPES),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
    maps: z.enum(FORM_FIELD_MAPS).default('none'),
  })
  .refine((f) => f.type !== 'select' || f.options.length > 0, { message: 'Add at least one option', path: ['options'] })
  .refine((f) => (f.maps !== 'email' || f.type === 'email') && (f.maps !== 'phone' || f.type === 'phone'), { message: 'Email and phone answers need an email / phone field', path: ['maps'] });

const formFields = {
  name: z.string().trim().min(1).max(120),
  fields: z
    .array(formFieldSchema)
    .min(1)
    .max(25)
    .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, { message: 'Field keys must be unique' })
    .refine((fs) => fs.some((f) => f.maps === 'email' || f.maps === 'phone'), { message: 'Add an email or phone field so the lead can be contacted' })
    .refine((fs) => FORM_FIELD_MAPS.filter((m) => m !== 'none' && m !== 'requirements').every((m) => fs.filter((f) => f.maps === m).length <= 1), { message: 'Each contact property can be filled by one field only' }),
  submitLabel: z.string().trim().min(1).max(40).default('Submit'),
  successMessage: z.string().trim().min(1).max(300).default('Thank you! We will get back to you soon.'),
  consent: websiteConsentSchema.default({ enabled: false, channels: [], text: '' }),
};
export const createWebsiteFormSchema = z.object(formFields);
export const updateWebsiteFormSchema = z
  .object(formFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const websiteAnalyticsQuerySchema = z.object({ days: z.coerce.number().int().refine((d) => [7, 30, 90].includes(d), 'Use 7, 30 or 90').default(30) });

// ------------------------------------------------------------------ widget (public)
const visitorId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const pageUrl = z.string().trim().max(2048).optional();
const utm = z.string().trim().max(200).optional();

export const widgetEventsSchema = z.object({
  visitorId,
  events: z
    .array(
      z.object({
        type: z.enum(['page_view', 'form_view', 'chat_open']),
        path: z.string().max(500).optional(),
        referrer: z.string().max(2048).optional(),
        utmSource: utm,
        utmMedium: utm,
        utmCampaign: utm,
        formId: uuid.optional(),
      }),
    )
    .min(1)
    .max(20),
});

export const widgetSubmitSchema = z.object({
  submissionId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  visitorId: visitorId.optional(),
  values: z.record(z.string().max(40), z.union([z.string().max(5000), z.boolean()])),
  consent: z.boolean().default(false),
  pageUrl,
  referrer: z.string().max(2048).optional(),
  utmSource: utm,
  utmMedium: utm,
  utmCampaign: utm,
  /** Milliseconds the form was open (bots submit instantly). */
  elapsedMs: z.number().int().min(0).max(86_400_000).optional(),
  /** Honeypot: a hidden field people never fill. */
  website: z.string().max(500).optional(),
});

export const widgetChatStartSchema = z.object({ visitorId: visitorId.optional(), pageUrl });
export const widgetChatMessageSchema = z.object({ token: z.string().min(20).max(100), text: z.string().trim().min(1).max(1000) });
export const widgetChatLeadSchema = z
  .object({
    token: z.string().min(20).max(100),
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().max(320).optional(),
    phone: z.string().trim().max(40).optional(),
    consent: z.boolean().default(false),
    website: z.string().max(500).optional(),
  })
  .refine((v) => !!v.email || !!v.phone, { message: 'Enter an email or phone number', path: ['email'] });
