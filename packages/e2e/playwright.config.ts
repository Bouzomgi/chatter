import { defineConfig, devices } from '@playwright/test'

// These tests register users and send messages, so they only run against an
// environment that has explicitly opted in. The deploy workflow sets
// E2E_ALLOW_WRITES for staging and never for prod. (They also make unique
// users per run, so they never touch an existing account's data.)
if (process.env.E2E_ALLOW_WRITES !== 'true') {
  throw new Error(
    'Browser E2E tests create data. Set E2E_ALLOW_WRITES=true to run them, and only against a non-prod environment.',
  )
}

const baseURL = process.env.CLIENT_URL
if (!baseURL) {
  throw new Error('CLIENT_URL is required (the deployed client, e.g. https://staging.chitchatter.link)')
}

export default defineConfig({
  testDir: './browser',
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // One worker: the tests share a real backend and should read cleanly in logs.
  fullyParallel: false,
  workers: 1,
  // No retries: a flaky pass would hide exactly the realtime races these
  // tests exist to catch.
  retries: 0,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
