import { defineConfig } from 'vitest/config'

// Deliberately has no `test` script in package.json: `pnpm test` runs every
// package's unit tests offline, and these hit a real deployed environment.
// Run them explicitly with `pnpm --filter @chatter/e2e run smoke`.
export default defineConfig({
  test: {
    include: ['smoke/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
})
