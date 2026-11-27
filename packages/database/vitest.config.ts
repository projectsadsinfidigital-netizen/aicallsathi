import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Each file boots its own embedded Postgres and applies all migrations.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
