import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectMock, openPullTab, setMockStorage } from '../support/mock-pull'

const quiet = 'No security scan for this pull request yet.'
const checking = 'Checking for a security scan…'
const title = 'Redesign the policy library empty state'

/** `policydesk-web` and `payments-api` have the scanner set up; `infra-config` does not. */
async function openPipeline(page: Page, workspaceId: string, repository: string, title: string, storage: Record<string, string> = {}) {
  await connectMock(page, workspaceId)
  await setMockStorage(page, storage)
  await page.getByRole('link', { name: new RegExp(repository) }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await openPullTab(page, 'Pipeline')
}

const openScanned = (page: Page, workspaceId: string, storage?: Record<string, string>) =>
  openPipeline(page, workspaceId, 'policydesk-web', title, storage)

/** Opens the pull request with no scan yet and the clock paused, so each read happens only when asked. */
async function openScannedPaused(page: Page, workspaceId: string, storage: Record<string, string> = {}) {
  // Hold the first scan read while navigating on real time so lazy routes load normally without a quick poll slipping ahead.
  await connectMock(page, workspaceId)
  await setMockStorage(page, { 'mock-scenario:scans': 'none', 'mock-delay:pull-request-scans': '600000', ...storage })
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await expect(page.getByRole('tab', { name: /^Pipeline\b/ })).toBeVisible()
  const mountedAt = await page.evaluate(() => Date.now())
  await openPullTab(page, 'Pipeline')
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5_000)
  await setMockStorage(page, { 'mock-delay:pull-request-scans': '' })
  const pausedAt = await page.evaluate(() => Date.now())
  // Jump to 1 s before the held first read finishes (any 3 s poll tick there is a no-op while it is in flight),
  // then step across it so the first read settles and TanStack Query's setTimeout(0) notification flushes to React.
  await page.clock.fastForward(mountedAt + 599_000 - pausedAt)
  await page.clock.runFor(1_200)
}

/** Lets the next quick reads happen, one every three seconds. */
async function readAgain(page: Page, times = 1) {
  for (let read = 0; read < times; read += 1) await page.clock.runFor(3_200)
}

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

  test('never says there is no scan while one that arrives on the fourth read may still be importing @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await openScannedPaused(page, team.workspaceId)
    await expect(page.getByRole('status').filter({ hasText: 'Loading security scan' })).toBeAttached()
    await expect(page.getByText(quiet)).toBeHidden()

    await readAgain(page)
    await expect(page.getByRole('status').filter({ hasText: checking })).toBeVisible()
    await expect(page.getByText(quiet)).toBeHidden()

    await readAgain(page)
    await expect(page.getByText(quiet)).toBeHidden()
    await setMockStorage(page, { 'mock-scenario:scans': '' })
    await readAgain(page)
    await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
  })

  test('finishes checking on the last quick read when an earlier read failed @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await openScannedPaused(page, team.workspaceId, { 'mock-fail:pull-request-scans': '1' })
    await expect(page.getByRole('heading', { name: 'Security scan couldn’t load' })).toBeVisible()
    await setMockStorage(page, { 'mock-fail:pull-request-scans': '' })
    // Seven answers after the one failure make the eight quick reads; nothing more is due for 30 seconds.
    await readAgain(page, 7)
    await expect(page.getByText(quiet)).toBeVisible()
  })

  test('checks again on a return to a pull request that had no scan @regression', async ({ page, team }) => {
    await team.as('admin')
    await openScanned(page, team.workspaceId, { 'mock-scenario:scans': 'none' })
    // Leave after the second read, so an empty list is already cached.
    await expect(page.getByText(checking).or(page.getByText(quiet))).toBeVisible()

    await page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link', { name: 'policydesk-web' }).click()
    // The pull request left behind has the same title in its breadcrumb: wait for the list page.
    await expect(page.getByRole('heading', { level: 1, name: 'policydesk-web' })).toBeVisible()
    await page.getByRole('link').filter({ hasText: title }).click()
    await openPullTab(page, 'Pipeline')
    await expect(page.getByRole('status').filter({ hasText: 'Loading security scan' })).toBeAttached()
    await expect(page.getByText(quiet)).toBeHidden()

    await expect(page.getByRole('status').filter({ hasText: checking })).toBeVisible()
    await setMockStorage(page, { 'mock-scenario:scans': '' })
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
      await page.clock.install()
      await team.as('admin')
      await openPipeline(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting', { 'mock-scenario:scans': 'none' })
      await expect(page.getByText(checking)).toBeVisible()
      await readAgain(page, 8)
      await expect(page.getByText(quiet)).toBeVisible()
      await expect(page.getByRole('heading', { name: /security scan/i })).toHaveCount(0)
    })
  }
})
