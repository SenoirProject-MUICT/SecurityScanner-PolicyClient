import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

// Screenshots differ between operating systems and processors, so these tests run only inside the
// official Playwright Docker image (linux/amd64), locally and on CI. See docs/visual-testing.md.
if (process.platform !== 'linux' || process.arch !== 'x64' || !existsSync('/ms-playwright')) {
  throw new Error('Visual tests only run inside the pinned Playwright Docker image. Use "pnpm test:visual" (compare) or "pnpm test:visual:update" (new approved images).')
}

const url = 'http://localhost:5392'

export default defineConfig({
  testDir: 'tests/visual',
  testMatch: '**/*.visual.spec.ts',
  outputDir: 'test-results/visual',
  snapshotPathTemplate: '{testDir}/{testFileDir}/__screenshots__/{testFileName}/{arg}{ext}',
  fullyParallel: true,
  workers: 2,
  // A retry would hide an unstable screenshot, which is the thing to fix.
  retries: 0,
  timeout: 150_000,
  forbidOnly: Boolean(process.env.CI),
  // A missing approved image is a failure; only --update-snapshots writes one.
  updateSnapshots: 'none',
  // On GitHub the blob is merged with the end-to-end reports, so failures show on the pull request.
  reporter: process.env.GITHUB_ACTIONS ? [['blob'], ['list'], ['github']] : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/visual' }]],
  projects: [{ name: 'visual' }],
  expect: {
    // A tall page takes several seconds to capture when the image runs emulated.
    timeout: 60_000,
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css',
      // Playwright's default colour tolerance (0.2) misses changes to pale colours, which most of
      // this interface uses. Rendering is repeatable, so the tolerance can be small.
      threshold: 0.02, maxDiffPixels: 10 },
  },
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 800 },
    baseURL: url,
    locale: 'en-US',
    timezoneId: 'UTC',
    contextOptions: { reducedMotion: 'reduce' },
    launchOptions: {
      // Draw the same pixels every time and on every processor: no repainting of only part of
      // the page, no drawing code picked by CPU features, and no font hinting, and whole-pixel text positions.
      args: ['--disable-partial-raster', '--disable-skia-runtime-opts', '--font-render-hinting=none', '--disable-lcd-text', '--disable-font-subpixel-positioning'],
    },
    trace: 'retain-on-failure',
  },
  webServer: {
    // A production build, not the dev server: nothing compiles or reloads while a test is looking.
    command: 'cd apps/client && ./node_modules/.bin/vite build -c vite.visual.config.ts && ./node_modules/.bin/vite preview -c vite.visual.config.ts --port 5392 --strictPort',
    url,
    env: { VITE_DATA_MODE: 'mock', VITE_MOCK_DELAY_MS: '50' },
    reuseExistingServer: false,
    timeout: 300_000,
  },
})
