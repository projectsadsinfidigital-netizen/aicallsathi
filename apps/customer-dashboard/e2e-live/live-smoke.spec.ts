import { expect, test, type Page } from '@playwright/test';

/**
 * READ-ONLY smoke test of the live site (https://aicallsathi.com by default).
 * It only opens pages: it never submits forms other than sign-in, and never creates,
 * edits or deletes anything. Signed-in checks run only when credentials are given:
 *   $env:E2E_EMAIL='...'; $env:E2E_PASSWORD='...'; pnpm test:e2e:live
 */
const API = process.env.LIVE_API_URL ?? 'https://api.aicallsathi.com';
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
const ORG_PAGES = [
  'overview', 'leads', 'contacts', 'pipeline', 'agents', 'campaigns', 'calls', 'conversations', 'messages',
  'workflows', 'appointments', 'website', 'integrations', 'reports', 'team', 'subscription', 'invoices',
  'settings', 'support',
];

/** Records API server errors and failed API requests while a test runs. */
function watchApi(page: Page) {
  const problems: string[] = [];
  page.on('response', (r) => {
    if (r.url().startsWith(API) && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    if (r.url().startsWith(API)) problems.push(`FAILED ${r.url()} ${r.failure()?.errorText}`);
  });
  return problems;
}

async function expectPageHealthy(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  await expect(page.getByText('Couldn’t load this').or(page.getByText("Couldn't load this"))).toHaveCount(0);
}

test.describe('public site', () => {
  test('API health and readiness', async ({ request }) => {
    expect((await (await request.get(`${API}/api/v1/health`)).json()).data.status).toBe('ok');
    expect((await (await request.get(`${API}/api/v1/health/ready`)).json()).data).toMatchObject({ status: 'ready', database: 'ok' });
  });

  test('landing page loads with plans from the API', async ({ page }) => {
    const problems = watchApi(page);
    await page.goto('/');
    await expect(page).toHaveTitle(/AI Call Sathi/);
    await expect(page.getByText('AI Call Sathi').first()).toBeVisible();
    await expect(page.getByText(/Starter/).first()).toBeVisible({ timeout: 30_000 }); // plans come from the API (CORS works)
    await expect(page.getByRole('link', { name: 'Contact sales' }).first()).toHaveAttribute('href', 'mailto:sales@aicallsathi.com');
    await expectPageHealthy(page);
    expect(problems).toEqual([]);
  });

  test('www redirects to the main domain', async ({ request }) => {
    const res = await request.get('https://www.aicallsathi.com/', { maxRedirects: 0 });
    expect([301, 307, 308]).toContain(res.status());
    expect(res.headers()['location']).toMatch(/^https:\/\/aicallsathi\.com\/?$/);
  });

  test('sign-in, sign-up and deep links load (SPA routing)', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in to AI Call Sathi' })).toBeVisible();
    await page.goto('/register');
    await expect(page.getByLabel('Password').first()).toBeVisible();
    await page.goto('/o/11111111-1111-4111-8111-111111111111/leads');
    await expect(page).toHaveURL(/\/login\?next=/);
  });

  test('wrong password is rejected', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('nobody-e2e@aicallsathi.com');
    await page.getByLabel('Password').fill('definitely-wrong-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText(/invalid|incorrect|wrong/i).first()).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('signed in (read-only)', () => {
  test.skip(!EMAIL || !PASSWORD, 'Set E2E_EMAIL and E2E_PASSWORD to run signed-in checks.');
  test.describe.configure({ mode: 'serial' });

  test('every dashboard page and the admin console load without errors', async ({ page }) => {
    test.setTimeout(300_000);
    const problems = watchApi(page);
    await page.goto('/login');
    await page.getByLabel('Email').fill(EMAIL!);
    await page.getByLabel('Password').fill(PASSWORD!);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });

    const orgId = /\/o\/([0-9a-f-]{36})/.exec(page.url())?.[1];
    const visited: string[] = [];
    if (orgId) {
      for (const slug of ORG_PAGES) {
        await page.goto(`/o/${orgId}/${slug}`);
        await expectPageHealthy(page);
        visited.push(slug);
      }
    }
    // Admin console (Superadmins only): open each link in its sidebar.
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
    if (!(await page.getByText('Superadmins only').count())) {
      const links = await page.locator('aside a[href^="/admin"], nav a[href^="/admin"]').evaluateAll((as) =>
        [...new Set(as.map((a) => a.getAttribute('href')!))]);
      for (const href of links) {
        await page.goto(href);
        await expectPageHealthy(page);
        visited.push(href);
      }
    }
    console.log(`Visited ${visited.length} pages: ${visited.join(', ')}`);
    expect(visited.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});
