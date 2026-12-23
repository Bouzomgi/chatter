import { defineConfig } from 'vitest/config'

// No `test` script in package.json on purpose: `pnpm test` runs offline unit
// tests, and these hit a real deployment. Run `pnpm --filter @chatter/e2e run smoke`.
export default defineConfig({
  test: {
    include: ['smoke/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
})
