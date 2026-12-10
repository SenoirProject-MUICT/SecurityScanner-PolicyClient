import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

// TEMPORARY: shows how a failed and a flaky test look in the report. Reverted before merge.
test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client.')

test('DEMO fails on purpose, waiting for a heading that does not exist @regression', async ({ page }) => {
  await openMockWorkspace(page)
  await expect(page.getByRole('heading', { name: 'This heading is not there' })).toBeVisible({ timeout: 3000 })
})

test('DEMO is flaky, failing on the first attempt only @regression', async ({ page }, testInfo) => {
  await openMockWorkspace(page)
  expect(testInfo.retry).toBeGreaterThan(0)
})
