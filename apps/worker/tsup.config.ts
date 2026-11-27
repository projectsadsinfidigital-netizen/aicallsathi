import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  noExternal: [/^@voxlead\//],
  // pg is CommonJS and must stay external; PGlite is test-only.
  external: ['pg', '@electric-sql/pglite'],
});
