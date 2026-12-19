import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PlatformSettingsDTO } from '@voxlead/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { AdminSettingsPage } from './AdminSettings';

const SID = `AC${'1'.repeat(32)}`;
const settings: PlatformSettingsDTO = {
  production: false,
  encryptionReady: true,
  integrationMode: { value: 'mock', source: 'env', envDefault: 'mock' },
  publicApiUrl: { value: null, source: 'env', envDefault: null },
  demoCall: { mode: 'simulated', source: 'admin', accountSid: SID, authTokenHint: '••••9z8y', fromNumber: '+14155550100', verifyServiceSid: null, complete: false },
  demoTesters: { numbers: [], ignoreHours: false, skipDailyLimits: false },
  demoVoice: { enabled: false, source: 'env', apiKeyHint: null, speaker: 'priya' },
  otpSms: { provider: 'twilio', source: 'env', enabled: false, authKeyHint: null, templateId: null },
  billing: {
    mode: 'sandbox',
    source: 'env',
    envDefault: 'sandbox',
    razorpay: { source: 'env', keyId: null, keySecretHint: null, webhookSecretHint: null, active: false, webhookUrl: 'https://api.test/api/v1/webhooks/razorpay' },
    stripe: { source: 'env', secretKeyHint: null, webhookSecretHint: null, active: false, webhookUrl: null },
  },
  updatedAt: null,
};
const sent: Array<{ method: string; path: string; body: unknown }> = [];

beforeEach(() => {
  sent.length = 0;
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'u1' } } }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1', '');
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (init?.method && init.method !== 'GET') {
      sent.push({ method: init.method, path, body: JSON.parse(String(init.body ?? '{}')) });
      if (path === '/admin/settings/demo-voice/test') return json({ ok: false, error: 'Invalid API key' });
      if (path === '/admin/settings/otp/test') return json({ ok: true });
      if (path === '/admin/settings/demo-call/test') return json({ account: { ok: true, name: 'AI Call Sathi', type: 'Trial', status: 'active' }, verify: { ok: false, error: 'Verify Service SID not set' }, fromNumber: { ok: true } });
      return json(settings);
    }
    if (path === '/admin/settings') return json(settings);
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

const render = () => renderRoutes([{ path: '/admin/settings', element: <AdminSettingsPage /> }], '/admin/settings');

describe('AdminSettingsPage', { timeout: 30_000 }, () => {
  it('switches customers to sandbox; live needs typing LIVE', async () => {
    render();
    await userEvent.click(await screen.findByRole('radio', { name: /Sandbox \/ trial/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save environment' }));
    await vi.waitFor(() => expect(sent[0]).toEqual({ method: 'PUT', path: '/admin/settings/integration-mode', body: { mode: 'sandbox' } }));
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Integration environment' })).getByRole('radio', { name: /^Live/ }));
    expect(screen.getByRole('button', { name: 'Save environment' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Type LIVE to confirm'), 'LIVE');
    expect(screen.getByRole('button', { name: 'Save environment' })).toBeEnabled();
  });

  it('never shows the token; sends it only when typed; tests the connection', async () => {
    render();
    const token = await screen.findByLabelText('Auth token');
    expect(token).toHaveValue('');
    expect(token).toHaveAttribute('type', 'password');
    expect(screen.getByText(/Saved \(••••9z8y\)/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Verify Service SID'), `VA${'2'.repeat(32)}`);
    await userEvent.click(screen.getByRole('button', { name: 'Save (preview mode)' }));
    await vi.waitFor(() =>
      expect(sent[0]).toEqual({ method: 'PUT', path: '/admin/settings/demo-call', body: { mode: 'simulated', accountSid: SID, fromNumber: '+14155550100', verifyServiceSid: `VA${'2'.repeat(32)}` } }),
    );
    await userEvent.type(screen.getByLabelText('Auth token'), 'new-token-value-1234');
    await userEvent.click(screen.getByRole('button', { name: /turn on live calls/ }));
    await vi.waitFor(() => expect(sent[1]).toMatchObject({ body: { mode: 'live', authToken: 'new-token-value-1234' } }));
    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/AI Call Sathi \(Trial, active\)/)).toBeInTheDocument();
    expect(screen.getByText(/Verify Service SID not set/)).toBeInTheDocument();
  });

  it('demo voice: needs a key to turn Sarvam on, sends the chosen voice, shows sample errors', async () => {
    render();
    const on = await screen.findByRole('button', { name: 'Save & use Sarvam voice' });
    expect(on).toBeDisabled();
    expect(screen.getByRole('button', { name: /Play sample/ })).toBeDisabled();
    expect(screen.getByLabelText('Voice')).toHaveValue('priya');
    await userEvent.selectOptions(screen.getByLabelText('Voice'), 'neha');
    await userEvent.type(screen.getByLabelText('Sarvam API key'), 'sk_typed_key_9999');
    await userEvent.click(screen.getByRole('button', { name: /Play sample/ }));
    expect(await screen.findByText('Sarvam: Invalid API key')).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({ method: 'POST', path: '/admin/settings/demo-voice/test', body: { speaker: 'neha', language: 'hi-IN', apiKey: 'sk_typed_key_9999' } });
    await userEvent.click(on);
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '/admin/settings/demo-voice', body: { enabled: true, speaker: 'neha', apiKey: 'sk_typed_key_9999' } }));
  });

  it('MSG91 OTP: needs key + template to turn on, never shows the key, sends only what was typed', async () => {
    render();
    const on = await screen.findByRole('button', { name: 'Save & use MSG91' });
    expect(on).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send test SMS' })).toBeDisabled();
    expect(screen.getByLabelText('MSG91 auth key')).toHaveAttribute('type', 'password');
    await userEvent.type(screen.getByLabelText('MSG91 auth key'), 'msg91TypedKey0001234');
    await userEvent.type(screen.getByLabelText('OTP template ID'), '6512ab34cd56ef7890123456');
    await userEvent.click(on);
    await vi.waitFor(() =>
      expect(sent.at(-1)).toEqual({ method: 'PUT', path: '/admin/settings/otp', body: { enabled: true, authKey: 'msg91TypedKey0001234', templateId: '6512ab34cd56ef7890123456' } }),
    );
  });

  it('billing: secrets are password fields, only typed values are sent, live needs typing LIVE', async () => {
    render();
    expect(await screen.findByText('https://api.test/api/v1/webhooks/razorpay')).toBeInTheDocument();
    expect(screen.getByLabelText('Razorpay key secret')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Stripe secret key')).toHaveAttribute('type', 'password');
    await userEvent.type(screen.getByLabelText('Razorpay key id'), 'rzp_test_AbCdEf12345678');
    await userEvent.type(screen.getByLabelText('Razorpay key secret'), 'rzpTestSecretValue7777');
    await userEvent.type(screen.getByLabelText('Razorpay webhook secret'), 'rzp-webhook-secret-5555');
    await userEvent.click(screen.getByRole('button', { name: 'Save billing' }));
    await vi.waitFor(() =>
      expect(sent.at(-1)).toEqual({ method: 'PUT', path: '/admin/settings/billing', body: { mode: 'sandbox', razorpay: { keyId: 'rzp_test_AbCdEf12345678', keySecret: 'rzpTestSecretValue7777', webhookSecret: 'rzp-webhook-secret-5555' } } }),
    );
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Billing mode' })).getByRole('radio', { name: /^Live/ }));
    expect(screen.getByRole('button', { name: 'Save billing' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Type LIVE to charge real money'), 'LIVE');
    expect(screen.getByRole('button', { name: 'Save billing' })).toBeEnabled();
  });
});
