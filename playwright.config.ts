import { defineConfig, devices } from '@playwright/test'
import { mockUrl, stackWebUrl } from './tests/e2e/support/env'
import { installed } from './tests/e2e/support/releases'
import type { Options } from './tests/e2e/support/fixtures'

const CI = Boolean(process.env.CI)
// The tests serve production builds, which load much faster. E2E_DEV_SERVER=1 uses the dev server
// instead, which is handier while writing a test.
const vite = 'pnpm exec vite'
const port = new URL(mockUrl).port
const mockServer = process.env.E2E_DEV_SERVER
  ? `${vite} --port ${port} --strictPort`
  : `${vite} build --outDir node_modules/.e2e-mock --emptyOutDir --logLevel warn && ${vite} preview --outDir node_modules/.e2e-mock --port ${port} --strictPort`

// "mock" runs the web client alone (VITE_DATA_MODE=mock). "stack" runs the real API and a
// disposable local Supabase, started and stopped through the verify skill's scripts.
const desktop = devices['Desktop Chrome']
const mobile = { ...devices['Desktop Chrome'], viewport: { width: 360, height: 780 } }

export default defineConfig<Options>({
  testDir: 'tests/e2e',
  testIgnore: '**/company-install/**', // Runs against two isolated stacks in ci-packaging.
  fullyParallel: true,
  expect: { timeout: 15_000 },
  timeout: 90_000,
  // CI runners have 4 cores. Locally, E2E_WORKERS raises the number on a machine with room to spare.
  workers: Number(process.env.E2E_WORKERS) || (CI ? 4 : 2),
  retries: CI ? 2 : 1,
  forbidOnly: CI,
  maxFailures: 0,
  // CI shards the run; the blobs are merged into one HTML report afterwards.
  reporter: CI ? [['blob'], ['list'], ['github'],
    ...(process.env.PLAYWRIGHT_GATE_REPORT ? [['./scripts/ci/playwright-gate-reporter.ts'] as [string]] : []),
  ] : [['list'], ['html', { open: 'never' }]],
  // @live needs real GitHub, so it only runs when asked for.
  grepInvert: process.env.E2E_LIVE ? undefined : /@live/,
  use: {
    // Every failed attempt keeps its trace, including the first try of a test that then passes.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: CI ? 'retain-on-failure' : 'off',
  },
  projects: [
    { name: 'mock', grepInvert: /@mobile/, use: { ...desktop, mode: 'mock', baseURL: mockUrl } },
    { name: 'mock-mobile', grep: /@mobile/, use: { ...mobile, mode: 'mock', baseURL: mockUrl } },
    { name: 'stack-setup', testMatch: /support\/stack\.setup\.ts/, teardown: 'stack-teardown' },
    { name: 'stack-teardown', testMatch: /support\/stack\.teardown\.ts/ },
    { name: 'stack', grepInvert: /@mobile/, dependencies: ['stack-setup'], workers: 1, use: { ...desktop, mode: 'stack', baseURL: stackWebUrl } },
    { name: 'stack-mobile', grep: /@mobile/, dependencies: ['stack-setup'], workers: 1, use: { ...mobile, mode: 'stack', baseURL: stackWebUrl } },
  ],
  // Stack-only runs (CI sets this for them) have no use for the mock client.
  webServer: process.env.E2E_NO_MOCK_SERVER ? undefined : {
    command: mockServer,
    cwd: 'apps/client',
    url: mockUrl,
    // The help site is built from the test pages, so its specs do not depend on what docs/help says.
    env: { VITE_DATA_MODE: 'mock', VITE_COMPANY_SERVER: process.env.E2E_COMPANY_SERVER ?? 'true', VITE_MOCK_DELAY_MS: '50', HELP_TEST_PAGES_DIR: 'tests/e2e/help/fixtures', POLICYDESK_APP_VERSION: installed },
    timeout: 180_000,
    // Another checkout's server on this port would silently test the wrong code.
    reuseExistingServer: false,
  },
})
