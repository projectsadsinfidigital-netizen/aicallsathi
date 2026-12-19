/**
 * Provider catalog and connection-test adapters. Only behaviour confirmed in
 * each provider's official docs (checked 2026-11-27) is implemented:
 *  - Twilio: GET /2010-04-01/Accounts/{sid}.json (status, type) and
 *    IncomingPhoneNumbers.json (incoming_phone_numbers[]), HTTP Basic.
 *  - Plivo:  GET /v1/Account/{auth_id}/ (account_type, name, cash_credits) and
 *    /Number/ (list key undocumented — parsed defensively), HTTP Basic.
 *  - Exotel: HTTP Basic api_key:api_token on api.exotel.com (Singapore) or
 *    api.in.exotel.com (Mumbai); credentials checked with a read-only GET of
 *    /v1/Accounts/{sid}/Calls.json. Number listing isn't verified → numbers are added manually.
 *  - Sarvam: header `api-subscription-key`; an invalid key returns 403 with
 *    error.code "invalid_api_key_error". There is no documented free key-check
 *    endpoint, so the test sends an EMPTY /translate request: a valid key gets a
 *    validation error before any work is done, an invalid key gets 403.
 *  - WhatsApp Cloud API: GET {GRAPH}/{phone-number-id}?fields=display_phone_number,
 *    verified_name,quality_rating with a Bearer token.
 *  - Meta lead ads: GET {GRAPH}/{page-id}?fields=id,name with the Page token.
 *  - Google Ads lead forms: no API call; the webhook carries the shared google_key.
 *  - SendGrid: GET /v3/scopes (Bearer) lists the key's scopes; sending needs "mail.send".
 * Hosts are fixed (no user-supplied URLs → no SSRF).
 */
import type { IntegrationEnvironment, ProviderDefinitionDTO } from '@voxlead/shared-types';

export interface DiscoveredNumber {
  e164: string;
  friendlyName: string | null;
  voiceEnabled: boolean;
  smsEnabled: boolean;
  providerRef: string | null;
}

export interface TestResult {
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
  numbers?: DiscoveredNumber[];
}

export interface ProviderAdapter extends ProviderDefinitionDTO {
  test?: (input: { credentials: Record<string, string>; config: Record<string, string>; environment: IntegrationEnvironment }, fetchImpl: typeof fetch) => Promise<TestResult>;
}

const E164 = /^\+[1-9]\d{6,14}$/;
const TIMEOUT_MS = 10_000;
/** Meta Graph API version used for WhatsApp Cloud API and lead ads. */
export const GRAPH = 'https://graph.facebook.com/v23.0';

function basic(user: string, pass: string) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

async function call(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<{ status: number; body: Record<string, any> | null } | { error: string }> {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (await res.json().catch(() => null)) as Record<string, any> | null;
    return { status: res.status, body };
  } catch {
    return { error: 'The provider could not be reached. Check your network and try again.' };
  }
}

const authFailure = (status: number) =>
  status === 401 || status === 403 ? 'The provider rejected these credentials.' : status === 404 ? 'Account not found — check the account ID.' : status === 429 ? 'The provider is rate-limiting requests. Try again shortly.' : `The provider returned an unexpected response (HTTP ${status}).`;

const MOCK_NUMBERS: DiscoveredNumber[] = [
  { e164: '+15550100001', friendlyName: 'Simulated line 1', voiceEnabled: true, smsEnabled: true, providerRef: 'mock-1' },
  { e164: '+15550100002', friendlyName: 'Simulated line 2', voiceEnabled: true, smsEnabled: false, providerRef: 'mock-2' },
];

export const PROVIDERS: ProviderAdapter[] = [
  {
    key: 'mock',
    name: 'AI Call Sathi Simulator',
    category: 'telephony',
    description: 'Simulated AI voice, telephony, WhatsApp, SMS and email for testing. Nothing is really sent, no charges.',
    availability: 'available',
    environments: ['mock'],
    fields: [],
    capabilities: ['outbound_calls', 'inbound_calls', 'phone_numbers', 'text_to_speech', 'speech_to_text', 'sms', 'whatsapp_messages', 'email'],
    credentialsHelp: 'No credentials needed.',
    docsUrl: null,
    supportsNumberSync: true,
    notes: ['Everything is simulated and clearly labelled. Numbers use the fictional +1 555-01xx range.', 'Simulated messages are marked delivered; nothing leaves AI Call Sathi.'],
    test: async () => ({ ok: true, message: 'Simulator ready (no real provider contacted).', details: { accountType: 'simulated' }, numbers: MOCK_NUMBERS }),
  },
  {
    key: 'sarvam',
    name: 'Sarvam AI',
    category: 'ai_voice',
    description: 'Indian-language speech-to-text, text-to-speech and translation.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [{ key: 'apiKey', label: 'API subscription key', secret: true, required: true, help: 'Create one in the Sarvam dashboard under Key management.' }],
    capabilities: ['text_to_speech', 'speech_to_text', 'translation'],
    credentialsHelp: 'Sarvam dashboard → Key management (indus.sarvam.ai/key-management).',
    docsUrl: 'https://docs.sarvam.ai/',
    supportsNumberSync: false,
    notes: [
      'Sarvam provides AI voice, not phone lines — pair it with a telephony provider (Exotel, Twilio or Plivo).',
      'The connection test sends an empty request that Sarvam rejects before doing any work, so no text or audio is processed.',
    ],
    test: async ({ credentials }, fetchImpl) => {
      const r = await call(fetchImpl, 'https://api.sarvam.ai/translate', {
        method: 'POST',
        headers: { 'api-subscription-key': credentials.apiKey!, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if ('error' in r) return { ok: false, message: r.error };
      const code = r.body?.error?.code;
      if (r.status === 403 && code === 'invalid_api_key_error') return { ok: false, message: 'Sarvam rejected this API key.' };
      if (r.status === 401 || r.status === 403) return { ok: false, message: 'Sarvam refused access for this key (check its permissions and plan).' };
      if (r.status === 429) return { ok: false, message: authFailure(429) };
      if (r.status >= 500) return { ok: false, message: 'Sarvam is having problems right now. Try again later.' };
      // 200 or a 4xx validation error means the key was accepted.
      return { ok: true, message: 'Sarvam accepted the API key.', details: { keyAccepted: true } };
    },
  },
  {
    key: 'exotel',
    name: 'Exotel',
    category: 'telephony',
    description: 'Indian telephony (ExoPhones) for domestic inbound and outbound calls.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [
      { key: 'accountSid', label: 'Account SID', secret: false, required: true, help: 'Shown in Exotel → Settings → API Settings.' },
      {
        key: 'region',
        label: 'Cluster',
        secret: false,
        required: true,
        options: [
          { value: 'api.in.exotel.com', label: 'Mumbai (api.in.exotel.com)' },
          { value: 'api.exotel.com', label: 'Singapore (api.exotel.com)' },
        ],
      },
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'apiToken', label: 'API token', secret: true, required: true },
      {
        key: 'appId',
        label: 'Call flow (App) ID',
        secret: false,
        required: false,
        help: 'Needed for AI calls: the number at the end of your flow URL in Exotel → App Bazaar (…/start_voice/12345).',
      },
    ],
    capabilities: ['outbound_calls', 'inbound_calls', 'phone_numbers', 'call_recording'],
    credentialsHelp: 'Exotel dashboard → Settings → API Settings (my.exotel.com/apisettings).',
    docsUrl: 'https://developer.exotel.com/api/',
    supportsNumberSync: false,
    notes: ['Recommended for Indian (+91) domestic calling.', 'Add your ExoPhone numbers manually after connecting.'],
    test: async ({ credentials, config }, fetchImpl) => {
      const host = config.region === 'api.exotel.com' ? 'api.exotel.com' : 'api.in.exotel.com';
      const r = await call(fetchImpl, `https://${host}/v1/Accounts/${encodeURIComponent(config.accountSid!)}/Calls.json?PageSize=1`, {
        headers: { Authorization: basic(credentials.apiKey!, credentials.apiToken!), Accept: 'application/json' },
      });
      if ('error' in r) return { ok: false, message: r.error };
      if (r.status !== 200) return { ok: false, message: authFailure(r.status) };
      return { ok: true, message: 'Exotel accepted the credentials.', details: { cluster: host } };
    },
  },
  {
    key: 'twilio',
    name: 'Twilio',
    category: 'telephony',
    description: 'International voice and SMS for supported destinations.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [
      { key: 'accountSid', label: 'Account SID', secret: false, required: true, placeholder: 'AC…', help: 'Twilio Console → Account info.' },
      { key: 'authToken', label: 'Auth token', secret: true, required: true },
    ],
    capabilities: ['outbound_calls', 'inbound_calls', 'phone_numbers', 'sms', 'call_recording'],
    credentialsHelp: 'Twilio Console → Account → API keys & tokens.',
    docsUrl: 'https://www.twilio.com/docs/iam/api/account',
    supportsNumberSync: true,
    notes: [
      'Use for supported international destinations. Do not assume Twilio can place calls from Indian +91 numbers — use Exotel for Indian domestic calling.',
      'Use a Trial account for sandbox testing; Twilio reports whether an account is Trial or Full.',
    ],
    test: async ({ credentials, config }, fetchImpl) => {
      const sid = config.accountSid!;
      const headers = { Authorization: basic(sid, credentials.authToken!), Accept: 'application/json' };
      const r = await call(fetchImpl, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, { headers });
      if ('error' in r) return { ok: false, message: r.error };
      if (r.status !== 200 || !r.body) return { ok: false, message: authFailure(r.status) };
      if (r.body.status !== 'active') return { ok: false, message: `The Twilio account is ${r.body.status ?? 'not active'}.` };
      const details = { accountType: r.body.type ?? null, accountName: r.body.friendly_name ?? null, status: r.body.status };
      const n = await call(fetchImpl, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/IncomingPhoneNumbers.json?PageSize=50`, { headers });
      const list = 'error' in n || n.status !== 200 ? [] : ((n.body?.incoming_phone_numbers as Array<Record<string, any>>) ?? []);
      const numbers = list
        .filter((x) => E164.test(String(x.phone_number ?? '')))
        .map((x) => ({ e164: String(x.phone_number), friendlyName: x.friendly_name ?? null, voiceEnabled: !!x.capabilities?.voice, smsEnabled: !!x.capabilities?.sms, providerRef: x.sid ?? null }));
      return { ok: true, message: `Connected to Twilio (${details.accountType ?? 'account'}).`, details, numbers };
    },
  },
  {
    key: 'plivo',
    name: 'Plivo',
    category: 'telephony',
    description: 'International voice and SMS for supported destinations.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [
      { key: 'authId', label: 'Auth ID', secret: false, required: true, placeholder: 'MA…', help: 'Plivo console overview page.' },
      { key: 'authToken', label: 'Auth token', secret: true, required: true },
    ],
    capabilities: ['outbound_calls', 'inbound_calls', 'phone_numbers', 'sms'],
    credentialsHelp: 'Plivo Console → Overview (Auth ID and Auth Token).',
    docsUrl: 'https://www.plivo.com/docs/account/api/account',
    supportsNumberSync: true,
    notes: ['Plivo reports "developer" for free trial accounts and "standard" for paid accounts.'],
    test: async ({ credentials, config }, fetchImpl) => {
      const id = config.authId!;
      const headers = { Authorization: basic(id, credentials.authToken!), Accept: 'application/json' };
      const r = await call(fetchImpl, `https://api.plivo.com/v1/Account/${encodeURIComponent(id)}/`, { headers });
      if ('error' in r) return { ok: false, message: r.error };
      if (r.status !== 200 || !r.body) return { ok: false, message: authFailure(r.status) };
      const details = { accountType: r.body.account_type ?? null, accountName: r.body.name ?? null, billingMode: r.body.billing_mode ?? null };
      const n = await call(fetchImpl, `https://api.plivo.com/v1/Account/${encodeURIComponent(id)}/Number/?limit=20`, { headers });
      // The list envelope key is not documented; accept `objects` or a bare array.
      const raw = 'error' in n || n.status !== 200 ? [] : Array.isArray(n.body) ? n.body : ((n.body?.objects as unknown[]) ?? []);
      const numbers = (raw as Array<Record<string, any>>)
        .map((x): DiscoveredNumber => ({
          e164: String(x.number ?? '').startsWith('+') ? String(x.number) : `+${x.number}`,
          friendlyName: x.alias ?? null,
          voiceEnabled: x.voice_enabled !== false,
          smsEnabled: !!x.sms_enabled,
          providerRef: String(x.number),
        }))
        .filter((x) => E164.test(x.e164));
      return { ok: true, message: `Connected to Plivo (${details.accountType ?? 'account'}).`, details, numbers };
    },
  },
  {
    key: 'whatsapp_cloud',
    name: 'WhatsApp Cloud API',
    category: 'messaging',
    description: 'Your own WhatsApp Business Account (Meta Cloud API): templates, replies and delivery receipts.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [
      { key: 'phoneNumberId', label: 'Phone number ID', secret: false, required: true, help: 'WhatsApp Manager / App dashboard → WhatsApp → API Setup → Phone number ID (not the phone number itself).' },
      { key: 'businessAccountId', label: 'WhatsApp Business Account ID', secret: false, required: true, help: 'Used to copy your approved message templates.' },
      { key: 'accessToken', label: 'Access token', secret: true, required: true, help: 'A System User access token with whatsapp_business_messaging and whatsapp_business_management permissions.' },
      { key: 'appSecret', label: 'App secret', secret: true, required: true, help: 'Your Meta app → Settings → Basic → App secret. Verifies that webhooks really come from Meta.' },
      { key: 'verifyToken', label: 'Webhook verify token', secret: true, required: true, help: 'Any random text. Enter the same value when you configure the webhook in your Meta app.' },
    ],
    capabilities: ['whatsapp_messages'],
    credentialsHelp: 'Meta Business Suite → WhatsApp Manager, and your Meta app dashboard (developers.facebook.com/apps).',
    docsUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api',
    supportsNumberSync: false,
    notes: [
      'Messages are sent from YOUR WhatsApp Business Account; Meta bills your account for conversations.',
      'Outside the 24-hour customer-service window only approved templates can be sent. Sync them from your account.',
      'After connecting, set the webhook URL shown on the account in your Meta app and subscribe to the "messages" field.',
    ],
    test: async ({ credentials, config }, fetchImpl) => {
      const r = await call(fetchImpl, `${GRAPH}/${encodeURIComponent(config.phoneNumberId!)}?fields=display_phone_number,verified_name,quality_rating`, {
        headers: { Authorization: `Bearer ${credentials.accessToken}`, Accept: 'application/json' },
      });
      if ('error' in r) return { ok: false, message: r.error };
      if (r.status !== 200 || !r.body) return { ok: false, message: r.body?.error?.message ? `Meta: ${String(r.body.error.message).slice(0, 200)}` : authFailure(r.status) };
      const details = { displayPhoneNumber: r.body.display_phone_number ?? null, verifiedName: r.body.verified_name ?? null, qualityRating: r.body.quality_rating ?? null };
      return { ok: true, message: `Connected to WhatsApp number ${details.displayPhoneNumber ?? config.phoneNumberId}.`, details };
    },
  },
  {
    key: 'meta_lead_ads',
    name: 'Meta lead ads',
    category: 'lead_source',
    description: 'Facebook and Instagram lead form submissions arrive as leads instantly.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [
      { key: 'pageId', label: 'Facebook Page ID', secret: false, required: true },
      { key: 'pageAccessToken', label: 'Page access token', secret: true, required: true, help: 'A long-lived Page token (or System User token) with leads_retrieval and pages_manage_metadata.' },
      { key: 'appSecret', label: 'App secret', secret: true, required: true, help: 'Your Meta app → Settings → Basic. Verifies that webhooks really come from Meta.' },
      { key: 'verifyToken', label: 'Webhook verify token', secret: true, required: true, help: 'Any random text; enter the same value in your Meta app webhook settings.' },
    ],
    capabilities: ['lead_forms'],
    credentialsHelp: 'Your Meta app dashboard (developers.facebook.com/apps) and Business Settings → System users.',
    docsUrl: 'https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving',
    supportsNumberSync: false,
    notes: [
      'In your Meta app, subscribe the Page to the "leadgen" webhook field using the URL shown on the account.',
      'New leads are never called or messaged automatically. Record consent or build a workflow to follow up.',
    ],
    test: async ({ credentials, config }, fetchImpl) => {
      const r = await call(fetchImpl, `${GRAPH}/${encodeURIComponent(config.pageId!)}?fields=id,name`, { headers: { Authorization: `Bearer ${credentials.pageAccessToken}`, Accept: 'application/json' } });
      if ('error' in r) return { ok: false, message: r.error };
      if (r.status !== 200 || !r.body) return { ok: false, message: r.body?.error?.message ? `Meta: ${String(r.body.error.message).slice(0, 200)}` : authFailure(r.status) };
      return { ok: true, message: `Connected to the Page “${r.body.name ?? config.pageId}”.`, details: { pageName: r.body.name ?? null } };
    },
  },
  {
    key: 'google_ads_leads',
    name: 'Google Ads lead forms',
    category: 'lead_source',
    description: 'Google Ads lead form submissions arrive as leads through a webhook.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [{ key: 'webhookKey', label: 'Webhook key', secret: true, required: true, help: 'Any random text (at least 16 characters). Enter the same key in the lead form’s webhook settings in Google Ads.' }],
    capabilities: ['lead_forms'],
    credentialsHelp: 'Google Ads → your lead form asset → Lead delivery → Webhook integration.',
    docsUrl: 'https://developers.google.com/google-ads/webhook/docs/overview',
    supportsNumberSync: false,
    notes: ['Use “Send test data” in Google Ads to check the connection; test leads are marked as tests.', 'New leads are never called or messaged automatically.'],
    test: async ({ credentials }) =>
      (credentials.webhookKey ?? '').length >= 16
        ? { ok: true, message: 'Ready to receive leads. Send test data from Google Ads to check the webhook.' }
        : { ok: false, message: 'Use a webhook key of at least 16 characters.' },
  },
  {
    key: 'sendgrid',
    name: 'SendGrid (Twilio)',
    category: 'email',
    description: 'Send email from your own verified SendGrid sender.',
    availability: 'available',
    environments: ['sandbox', 'live'],
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'SG.…', help: 'Settings → API Keys. "Restricted access" with Mail Send is enough.' },
      { key: 'fromEmail', label: 'From email', secret: false, required: true, help: 'A verified single sender or an address on your authenticated domain.' },
      { key: 'fromName', label: 'From name', secret: false, required: false },
    ],
    capabilities: ['email'],
    credentialsHelp: 'SendGrid → Settings → API Keys and Sender Authentication.',
    docsUrl: 'https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send',
    supportsNumberSync: false,
    notes: ['Every email includes an unsubscribe link; unsubscribes are added to your suppression list automatically.'],
    test: async ({ credentials, config }, fetchImpl) => {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(config.fromEmail ?? '')) return { ok: false, message: 'Enter a valid From email.' };
      const r = await call(fetchImpl, 'https://api.sendgrid.com/v3/scopes', { headers: { Authorization: `Bearer ${credentials.apiKey}`, Accept: 'application/json' } });
      if ('error' in r) return { ok: false, message: r.error };
      if (r.status !== 200) return { ok: false, message: authFailure(r.status) };
      const scopes = Array.isArray(r.body?.scopes) ? (r.body!.scopes as string[]) : [];
      if (!scopes.includes('mail.send')) return { ok: false, message: 'This API key cannot send mail (missing the Mail Send permission).' };
      return { ok: true, message: 'SendGrid accepted the API key.', details: { fromEmail: config.fromEmail } };
    },
  },
];

/** Providers that can send each messaging channel. */
export const MESSAGING_PROVIDERS: Record<'whatsapp' | 'sms' | 'email', string[]> = {
  whatsapp: ['mock', 'whatsapp_cloud'],
  sms: ['mock', 'twilio'],
  email: ['mock', 'sendgrid'],
};

export function getProvider(key: string): ProviderAdapter | undefined {
  return PROVIDERS.find((p) => p.key === key);
}

/** The public catalog (strips the test functions). */
export function catalogEntry(p: ProviderAdapter): ProviderDefinitionDTO {
  const { test: _test, ...dto } = p;
  return dto;
}
