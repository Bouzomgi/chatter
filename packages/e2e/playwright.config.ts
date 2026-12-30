import { defineConfig, devices } from '@playwright/test'

// These tests write data: only run where E2E_ALLOW_WRITES is set (staging, never prod).
if (process.env.E2E_ALLOW_WRITES !== 'true') {
  throw new Error(
    'Browser E2E tests create data. Set E2E_ALLOW_WRITES=true to run them, and only against a non-prod environment.'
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
  // Tests make their own users, so they can run in parallel. 3 workers fits a
  // 4-vCPU CI runner (each test drives two browsers); E2E_WORKERS overrides.
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 3),
  // No retries: a flaky pass would hide the realtime races these tests catch.
  retries: 0,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    // Set where the stage is locked (packages/server/lib/staging-lock.ts).
    httpCredentials: process.env.STAGING_ACCESS_KEY
      ? { username: 'staging', password: process.env.STAGING_ACCESS_KEY }
      : undefined,
    // Traces hold passwords and session cookies, and CI uploads what a failed run leaves.
    trace: process.env.CI ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
