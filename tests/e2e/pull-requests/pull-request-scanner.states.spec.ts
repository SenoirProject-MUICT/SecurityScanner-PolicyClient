import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectMock, openPullTab, setMockStorage } from '../support/mock-pull'

const quiet = 'No security scan for this pull request yet.'

/** `policydesk-web` and `payments-api` have the scanner set up; `infra-config` does not. */
async function openPipeline(page: Page, workspaceId: string, repository: string, title: string, storage: Record<string, string> = {}) {
  await connectMock(page, workspaceId)
  await setMockStorage(page, storage)
  await page.getByRole('link', { name: new RegExp(repository) }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await openPullTab(page, 'Pipeline')
}

const openScanned = (page: Page, workspaceId: string, storage?: Record<string, string>) =>
  openPipeline(page, workspaceId, 'policydesk-web', 'Redesign the policy library empty state', storage)

test.describe('Security scan states', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('shows a skeleton, not an empty state, while scans are slow @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await openScanned(page, team.workspaceId, { 'mock-delay:pull-request-scans': '600000' })
    await expect(page.getByRole('status').filter({ hasText: 'Loading security scan' })).toBeVisible()
    await expect(page.getByText(quiet)).toBeHidden()
    await page.clock.fastForward(601_000)
    await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
  })

  test('shows an error with a retry when scans fail to load @regression', async ({ page, team }) => {
    await team.as('admin')
    await openScanned(page, team.workspaceId, { 'mock-fail:pull-request-scans': '1' })
    await expect(page.getByRole('heading', { name: 'Security scan couldn’t load' })).toBeVisible()
    await setMockStorage(page, { 'mock-fail:pull-request-scans': '' })
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
  })

  test('keeps the skeleton while the first empty answer may still be an import in progress @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await setMockStorage(page, { 'mock-scenario:scans': 'none' })
    // With the clock paused the second read, three seconds after the first, happens only when asked.
    await page.clock.pauseAt(Date.now() + 60_000)
    await page.getByRole('link', { name: /policydesk-web/ }).click()
    await page.clock.runFor(500)
    await page.getByRole('link').filter({ hasText: 'Redesign the policy library empty state' }).click()
    await page.clock.runFor(500)
    await openPullTab(page, 'Pipeline')
    await page.clock.runFor(500)
    await expect(page.getByRole('status').filter({ hasText: 'Loading security scan' })).toBeAttached()
    await expect(page.getByText(quiet)).toBeHidden()
    await setMockStorage(page, { 'mock-scenario:scans': '' })
    await page.clock.runFor(3_500)
    await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
    await expect(page.getByText(quiet)).toBeHidden()
  })

  test('shows a scan that arrives later without a reload @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await openScanned(page, team.workspaceId, { 'mock-scenario:scans': 'none' })
    await expect(page.getByText(quiet)).toBeVisible()
    await setMockStorage(page, { 'mock-scenario:scans': '' })
    await page.clock.fastForward(31_000)
    await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
  })

  test('hides the whole section when the repository has no scanner and no scan @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPipeline(page, team.workspaceId, 'infra-config', 'Rotate staging database credentials')
    await expect(page.getByRole('group', { name: 'Checks in start order' }).or(page.getByRole('button', { name: /^CI \d of \d$/ }))).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Loading security scan' })).toBeHidden()
    await expect(page.getByText(/security scan/i)).toHaveCount(0)
  })

  for (const tag of ['@regression', '@mobile']) {
    test(`says in one line that a set-up scanner has no scan for this pull request ${tag}`, async ({ page, team }) => {
      await team.as('admin')
      await openPipeline(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')
      await expect(page.getByText(quiet)).toBeVisible()
      await expect(page.getByRole('heading', { name: /security scan/i })).toHaveCount(0)
    })
  }
})
