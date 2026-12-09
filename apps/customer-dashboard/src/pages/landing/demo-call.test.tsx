import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderRoutes } from '@/test/render';
import { DemoCallSection } from './DemoCall';

const config = {
  mode: 'simulated',
  languages: [
    { code: 'en-IN', label: 'English (India)', native: 'English' },
    { code: 'hi-IN', label: 'Hindi', native: 'हिन्दी' },
    { code: 'ta-IN', label: 'Tamil', native: 'தமிழ்' },
  ],
  consentText: 'I agree to receive one automated AI demo call from AI Call Sathi on this number.',
};
const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
let mode = 'simulated';

beforeEach(() => {
  sent.length = 0;
  mode = 'simulated';
  vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: null }, error: null } as never);
  vi.spyOn(supabase.auth, 'onAuthStateChange').mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } } as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/api/v1', '');
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : data), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'));
      sent.push({ path, body });
      if (path === '/public/demo-call') return json({ requestId: 'r1', token: 't'.repeat(32), phoneMasked: '+91 98•••••210', expiresAt: '', ...(mode === 'simulated' ? { devCode: '424242' } : {}) }, 201);
      if (path === '/public/demo-call/r1/verify') {
        if (body.code !== '424242') return json({ error: { code: 'DEMO_OTP_INVALID', message: 'That code is not correct.', details: { attemptsLeft: 4 } } }, 422);
        return json({ status: mode === 'simulated' ? 'simulated' : 'calling', mode, language: 'hi-IN', error: null });
      }
      if (path === '/public/demo-call/r1/status') return json({ status: 'in_progress', mode: 'live', language: 'hi-IN', error: null });
    }
    if (path === '/public/demo-call/config') return json({ ...config, mode });
    return json(null);
  });
});
afterEach(() => vi.restoreAllMocks());

const render = () => renderRoutes([{ path: '/', element: <DemoCallSection /> }], '/');

async function fillDetails() {
  await userEvent.click(await screen.findByRole('radio', { name: /हिन्दी/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await userEvent.type(screen.getByLabelText('Mobile number'), '98765 43210');
  expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  await userEvent.click(screen.getByLabelText(/I agree to receive one automated AI demo call/));
  await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
}

// Multi-step form with lots of typing; allow more time on slow machines.
describe('DemoCallSection', { timeout: 30_000 }, () => {
  it('language → number + consent → code → in-browser call (preview mode)', async () => {
    render();
    await fillDetails();
    expect(sent[0]).toMatchObject({ path: '/public/demo-call', body: { phone: '98765 43210', language: 'hi-IN', consent: true } });
    expect(await screen.findByText('Preview mode: your code is 424242')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('One-time code'), '111111');
    await userEvent.click(screen.getByRole('button', { name: /Verify & start demo/ }));
    expect(await screen.findByText('That code is not correct.')).toBeInTheDocument();
    expect(screen.getByText('4 attempt(s) left.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Fill it in' }));
    await userEvent.click(screen.getByRole('button', { name: /Verify & start demo/ }));
    expect(await screen.findByText('Incoming call · AI Call Sathi AI')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Accept/ }));
    expect(await screen.findByText(/नमस्ते/)).toBeInTheDocument();
  });

  it('live mode: no code on screen, then shows the call status', async () => {
    mode = 'live';
    render();
    await fillDetails();
    expect(await screen.findByText(/Sent by SMS to \+91 98•••••210/)).toBeInTheDocument();
    expect(screen.queryByText(/Preview mode/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('One-time code'), '424242');
    await userEvent.click(screen.getByRole('button', { name: /Verify & call me/ }));
    expect(await screen.findByText('You’re on the call')).toBeInTheDocument();
  });

  it('never sends without consent', async () => {
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    await userEvent.type(screen.getByLabelText('Mobile number'), '9876543210');
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
    expect(sent).toHaveLength(0);
  });
});
