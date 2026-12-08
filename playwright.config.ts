import { defineConfig, devices } from '@playwright/test'
import { mockUrl, stackWebUrl } from './tests/e2e/support/env'
import type { Options } from './tests/e2e/support/fixtures'

// "mock" runs the web client alone (VITE_DATA_MODE=mock). "stack" runs the real API and a
// disposable local Supabase, started and stopped through the verify skill's scripts.
const desktop = devices['Desktop Chrome']
const mobile = { ...devices['Desktop Chrome'], viewport: { width: 360, height: 780 } }

export default defineConfig<Options>({
  testDir: 'tests/e2e',
  fullyParallel: true,
  // The mock client adds artificial loading delays, and a cold dev server compiles pages on demand.
  expect: { timeout: 15_000 },
  timeout: 90_000,
  // Several browsers against one dev server get slow enough to time out on a busy machine.
  workers: 2,
  retries: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { open: 'never' }]],
  // @live needs real GitHub, so it only runs when asked for.
  grepInvert: process.env.E2E_LIVE ? undefined : /@live/,
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'mock', grepInvert: /@mobile/, use: { ...desktop, mode: 'mock', baseURL: mockUrl } },
    { name: 'mock-mobile', grep: /@mobile/, use: { ...mobile, mode: 'mock', baseURL: mockUrl } },
    { name: 'stack-setup', testMatch: /support\/stack\.setup\.ts/, teardown: 'stack-teardown' },
    { name: 'stack-teardown', testMatch: /support\/stack\.teardown\.ts/ },
    { name: 'stack', grepInvert: /@mobile/, dependencies: ['stack-setup'], workers: 1, use: { ...desktop, mode: 'stack', baseURL: stackWebUrl } },
    { name: 'stack-mobile', grep: /@mobile/, dependencies: ['stack-setup'], workers: 1, use: { ...mobile, mode: 'stack', baseURL: stackWebUrl } },
  ],
  webServer: {
    command: `pnpm --filter @policydesk/client exec vite --port ${new URL(mockUrl).port} --strictPort`,
    url: mockUrl,
    env: { VITE_DATA_MODE: 'mock' },
    // Another checkout's server on this port would silently test the wrong code.
    reuseExistingServer: false,
  },
})
