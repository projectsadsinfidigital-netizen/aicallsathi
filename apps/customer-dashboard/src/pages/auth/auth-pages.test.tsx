import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabase';
import { renderWithProviders } from '@/test/render';
import { LoginPage } from './LoginPage';
import { RegisterPage } from './RegisterPage';

afterEach(() => vi.restoreAllMocks());

describe('LoginPage', () => {
  it('validates before contacting Supabase', async () => {
    const signIn = vi.spyOn(supabase.auth, 'signInWithPassword');
    renderWithProviders(<LoginPage />, '/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByText('Enter your password')).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('shows a generic message for bad credentials', async () => {
    vi.spyOn(supabase.auth, 'signInWithPassword').mockResolvedValue({
      data: { user: null, session: null },
      error: Object.assign(new Error('Invalid login credentials'), { code: 'invalid_credentials', status: 400 }),
    } as never);
    renderWithProviders(<LoginPage />, '/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'someone@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Incorrect email or password.')).toBeInTheDocument();
  });

  it('offers to resend confirmation for unconfirmed emails', async () => {
    vi.spyOn(supabase.auth, 'signInWithPassword').mockResolvedValue({
      data: { user: null, session: null },
      error: Object.assign(new Error('Email not confirmed'), { code: 'email_not_confirmed', status: 400 }),
    } as never);
    renderWithProviders(<LoginPage />, '/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'new@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Confirm your email first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend email' })).toBeInTheDocument();
  });
});

describe('RegisterPage', () => {
  it('enforces the password policy and terms', async () => {
    const signUp = vi.spyOn(supabase.auth, 'signUp');
    renderWithProviders(<RegisterPage />, '/register');
    await userEvent.type(await screen.findByLabelText('Full name'), 'Asha Rao');
    await userEvent.type(screen.getByLabelText('Work email'), 'asha@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'weakpass');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Use at least 10 characters')).toBeInTheDocument();
    expect(screen.getByText('You must accept the terms to continue')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
    expect(signUp).not.toHaveBeenCalled();
  });

  it('requires the confirmation to match a valid password', async () => {
    const signUp = vi.spyOn(supabase.auth, 'signUp');
    renderWithProviders(<RegisterPage />, '/register');
    await userEvent.type(await screen.findByLabelText('Full name'), 'Asha Rao');
    await userEvent.type(screen.getByLabelText('Work email'), 'asha@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'GoodPassw0rd');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'GoodPassw0rX');
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('signs up with name metadata and a confirmation redirect', async () => {
    const signUp = vi.spyOn(supabase.auth, 'signUp').mockResolvedValue({ data: { user: null, session: null }, error: null } as never);
    const { router } = renderWithProviders(<RegisterPage />, '/register');
    await userEvent.type(await screen.findByLabelText('Full name'), 'Asha Rao');
    await userEvent.type(screen.getByLabelText('Work email'), 'Asha@Example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'GoodPassw0rd');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'GoodPassw0rd');
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await vi.waitFor(() => expect(signUp).toHaveBeenCalled());
    expect(signUp).toHaveBeenCalledWith({
      email: 'asha@example.com',
      password: 'GoodPassw0rd',
      options: { data: { full_name: 'Asha Rao' }, emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/check-email'));
  });
});
