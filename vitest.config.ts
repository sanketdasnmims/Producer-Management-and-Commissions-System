import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts'],
    // Roles belong to the whole server, so tests that share one take turns.
    fileParallelism: !process.env.TEST_DATABASE_URL,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
