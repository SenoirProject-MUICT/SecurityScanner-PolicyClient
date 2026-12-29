import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectMock, openPullTab, setMockStorage } from '../support/mock-pull'

const title = 'Redesign the policy library empty state'
const notice = 'No result from GitHub yet. It has been over 30 minutes since this scan started.'

type ScanMode = 'scanning' | 'scanning-stalled' | 'scanning-stalled-advisory' | 'completed-unordered'

async function openScan(page: Page, scans: ScanMode) {
  await setMockStorage(page, { 'mock-scenario:scans': scans })
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await openPullTab(page, 'Pipeline')
  return page.getByRole('region', { name: 'Security scan' })
}

test.describe('Stalled security scan', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('a fresh scanning run still shows Scanning without the notice @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, 'scanning')

    await expect(scan.getByText('Scanning', { exact: true })).toBeVisible({ timeout: 5_000 })
    await expect(scan.getByText('Security scan in progress')).toBeVisible()
    await expect(scan.getByText(notice)).toBeHidden()
    await expect(scan.getByRole('button', { name: 'Scan again' })).toBeHidden()
  })

  for (const tag of ['@regression', '@mobile']) {
    test(`a scanning run over 30 minutes old shows the calm notice, GitHub link and Scan again ${tag}`, async ({ page, team }) => {
      if (tag === '@mobile') await page.setViewportSize({ width: 390, height: 844 })
      await team.as('admin')
      await connectMock(page, team.workspaceId)
      const scan = await openScan(page, 'scanning-stalled')

      await expect(scan.getByText(notice, { exact: true })).toBeVisible({ timeout: 5_000 })
      await expect(scan.getByRole('link', { name: 'View on GitHub' })).toHaveAttribute('href', /\/actions\/runs\/48$/)
      await expect(scan.getByText('Scanning', { exact: true })).toHaveCount(0)
      await expect(scan.getByText('Security scan in progress')).toHaveCount(0)

      const start = scan.getByRole('button', { name: 'Scan again' })
      await expect(start).toBeVisible()
      await start.click()
      const dialog = page.getByRole('dialog', { name: 'Scan again?' })
      await dialog.getByRole('button', { name: 'Scan again' }).click()
      await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeVisible()
    })
  }

  test('a Scan again whose new attempt never imports stops following after 30 minutes @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await setMockStorage(page, { 'mock-scenario:scan-again': 'never_imports' })
    const scan = await openScan(page, 'scanning-stalled')

    await scan.getByRole('button', { name: 'Scan again' }).click()
    const dialog = page.getByRole('dialog', { name: 'Scan again?' })
    await dialog.getByRole('button', { name: 'Scan again' }).click()
    await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeVisible({ timeout: 5_000 })
    await expect(scan.getByText(notice)).toBeHidden()

    // Still followed just before the 30-minute threshold.
    await page.clock.fastForward(29 * 60_000)
    await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeVisible()

    await page.clock.fastForward(2 * 60_000)
    await page.clock.runFor(500)
    await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeHidden()
    await expect(scan.getByText(notice, { exact: true })).toBeVisible()
    await expect(scan.getByRole('button', { name: 'Scan again' })).toBeVisible()
  })

  test('a stalled advisory scan appears once with its reason @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, 'scanning-stalled-advisory')

    await expect(scan.getByText(notice, { exact: true })).toHaveCount(1, { timeout: 5_000 })
    await expect(scan.getByRole('link', { name: 'View on GitHub' })).toHaveCount(1)
    await expect(scan.getByText(/comes from a fork/)).toBeVisible()
  })

  test('keeps a completed run in history when it is not the current result @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, 'completed-unordered')

    await expect(scan.getByRole('heading', { name: /Security scan.*Allowed/i })).toBeVisible({ timeout: 5_000 })
    const history = scan.getByText('1 earlier run', { exact: true })
    await expect(history).toBeVisible()
    await history.click()
    await scan.getByText('Run #102 · Attempt 1', { exact: true }).click()
    const earlier = scan.getByRole('article').filter({ has: page.getByRole('heading', { name: /Earlier security scan.*Blocked/i }) })
    await expect(earlier).toBeVisible()
    await expect(earlier.getByRole('link', { name: 'View on GitHub' })).toBeVisible()
  })
})
