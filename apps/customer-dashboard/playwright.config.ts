import { defineConfig, devices } from '@playwright/test';

/**
 * Phase 1 E2E: browser-level flows that need no backend (routing guards,
 * client-side validation, responsive layout). Full sign-up → org → invite
 * journeys need local Supabase (Docker) and are listed in docs/phase-1-report.md.
 */
const PORT = 5179;
const OUT_DIR = 'node_modules/.cache/e2e-dist';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  // Tests the production bundle via `vite preview`, which also avoids clashing
  // with a running `pnpm dev` (Vite allows one dev server per project).
  webServer: {
    command: `pnpm exec vite build --outDir ${OUT_DIR} --emptyOutDir && pnpm exec vite preview --outDir ${OUT_DIR} --port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      // Public placeholders: no request reaches them in these tests.
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
      VITE_SUPABASE_ANON_KEY: 'e2e-placeholder-anon-key',
      VITE_API_URL: 'http://127.0.0.1:4999',
    },
  },
});
