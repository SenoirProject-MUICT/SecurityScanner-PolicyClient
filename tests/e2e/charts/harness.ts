import type { Page } from '@playwright/test'
import { test } from '@playwright/test'
import path from 'node:path'
import { startHarnessServer, type HarnessServer } from '../date-range/server'

/** Serves the chart harness for one spec file and opens one of its views. */
export function useChartHarness() {
  let harness: HarnessServer
  test.beforeAll(async () => {
    harness = await startHarnessServer(path.join(__dirname, 'harness'))
  })
  test.afterAll(async () => {
    await harness?.close()
  })
  return async (page: Page, view = 'day', theme = 'light') => {
    await page.goto(`${harness.url}/?view=${view}&theme=${theme}`)
  }
}
