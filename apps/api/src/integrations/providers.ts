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
 * Hosts are fixed (no user-supplied URLs → no SSRF).
 */
import type { IntegrationEnvironment, ProviderCapability, ProviderDefinitionDTO } from '@voxlead/shared-types';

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

const planned = (key: string, name: string, category: ProviderDefinitionDTO['category'], description: string, capabilities: ProviderCapability[], phase: number): ProviderAdapter => ({
  key,
  name,
  category,
  description,
  availability: 'planned',
  plannedPhase: phase,
  environments: [],
  fields: [],
  capabilities,
  credentialsHelp: '',
  docsUrl: null,
  supportsNumberSync: false,
  notes: [`Coming in Phase ${phase}.`],
});

export const PROVIDERS: ProviderAdapter[] = [
  {
    key: 'mock',
    name: 'VoxLead Simulator',
    category: 'telephony',
    description: 'Simulated AI voice + telephony for testing. No real calls, no charges.',
    availability: 'available',
    environments: ['mock'],
    fields: [],
    capabilities: ['outbound_calls', 'inbound_calls', 'phone_numbers', 'text_to_speech', 'speech_to_text'],
    credentialsHelp: 'No credentials needed.',
    docsUrl: null,
    supportsNumberSync: true,
    notes: ['Everything is simulated and clearly labelled. Numbers use the fictional +1 555-01xx range.'],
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
  planned('whatsapp_cloud', 'WhatsApp Cloud API', 'messaging', 'Your WhatsApp Business Account via Meta’s official onboarding.', ['whatsapp_messages'], 8),
  planned('meta_lead_ads', 'Meta lead ads', 'lead_source', 'Facebook and Instagram lead forms via OAuth.', ['lead_forms'], 8),
  planned('google_ads_leads', 'Google Ads lead forms', 'lead_source', 'Google Ads lead form extensions via OAuth.', ['lead_forms'], 8),
  planned('sms', 'SMS provider', 'messaging', 'Bring your own SMS provider.', ['sms'], 8),
  planned('email', 'Email provider', 'email', 'Bring your own email sending provider.', ['email'], 8),
];

export function getProvider(key: string): ProviderAdapter | undefined {
  return PROVIDERS.find((p) => p.key === key);
}

/** The public catalog (strips the test functions). */
export function catalogEntry(p: ProviderAdapter): ProviderDefinitionDTO {
  const { test: _test, ...dto } = p;
  return dto;
}
