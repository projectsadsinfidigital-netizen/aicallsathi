import { expect, test } from '@playwright/test';

test.describe('unauthenticated access', () => {
  test('protected routes redirect to login and keep the destination', async ({ page }) => {
    await page.goto('/o/11111111-1111-4111-8111-111111111111/team');
    await expect(page).toHaveURL(/\/login\?next=%2Fo%2F11111111-1111-4111-8111-111111111111%2Fteam$/);
    await expect(page.getByRole('heading', { name: 'Sign in to AI Call Sathi' })).toBeVisible();
  });

  test('root shows the landing page when signed out', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    await expect(page.getByRole('link', { name: /sign in|log in/i }).first()).toBeVisible();
  });

  test('unknown routes show a not-found page', async ({ page }) => {
    await page.goto('/definitely/not/here');
    await expect(page.getByText('Page not found')).toBeVisible();
  });
});

test.describe('login form', () => {
  test('validates input client-side', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();
    await expect(page.getByText('Enter your password')).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
  });

  test('links to registration and password reset', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('link', { name: 'Forgot password?' }).click();
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  });
});

test.describe('registration form', () => {
  test('enforces the password policy', async ({ page }) => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('Asha Rao');
    await page.getByLabel('Work email').fill('asha@example.com');
    await page.getByLabel('Password', { exact: true }).fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Use at least 10 characters')).toBeVisible();
    await expect(page.getByText('You must accept the terms to continue')).toBeVisible();
  });
});

test.describe('invitation links', () => {
  test('require sign-in first', async ({ page }) => {
    await page.goto('/invitations/accept?token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    await expect(page).toHaveURL(/\/login\?next=%2Finvitations%2Faccept/);
  });
});

test.describe('password reset page', () => {
  test('explains an invalid or expired link when there is no recovery session', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(page.getByText('This reset link is invalid or has expired')).toBeVisible();
  });
});
