import { defineConfig, devices } from '@playwright/test';

/** Read-only smoke test of the deployed site. Run: pnpm test:e2e:live (see e2e-live/live-smoke.spec.ts). */
export default defineConfig({
  testDir: './e2e-live',
  retries: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: process.env.LIVE_APP_URL ?? 'https://aicallsathi.com', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] }, grep: /public site/ },
  ],
});
