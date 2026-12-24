import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectMock, openPullTab } from '../support/mock-pull'

async function checkPipeline(page: Page, workspaceId: string) {
  await connectMock(page, workspaceId)
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  const entry = page.getByRole('link', { name: /Redesign the policy library empty state/ })
  await expect(entry).toContainText('Needs review')
  await entry.click()
  await expect(page.locator('main').getByText('Needs review', { exact: true })).toBeVisible()
  await openPullTab(page, 'Pipeline')
  await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
  await expect(page.getByText("This PR comes from a fork. GitHub doesn't give forks the scanner's secret key, so the scan couldn't run fully.")).toBeVisible()
  await expect(page.getByRole('link', { name: 'Watch live on GitHub' }).first()).toBeVisible()
  await expect(page.getByText('Run tests', { exact: true })).toBeVisible()
  const log = page.getByRole('button', { name: 'View log for Build' })
  await log.click()
  const viewer = page.getByRole('dialog', { name: 'Build' })
  await expect(viewer).toBeVisible()
  await expect(viewer.getByText('<build> complete', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(log).toBeFocused()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
}

test('shows a trusted verdict, advisory history, live steps and plain-text logs @regression @a11y', async ({ page, team, mode }) => {
  test.skip(mode !== 'mock', 'mock data only')
  await team.as('admin')
  await checkPipeline(page, team.workspaceId)
})

test('fits scanner results and the log sheet on a phone @mobile', async ({ page, team, mode }) => {
  test.skip(mode !== 'mock', 'mock data only')
  await team.as('admin')
  await checkPipeline(page, team.workspaceId)
})

test('keeps the scan log after only the decision job was re-run @regression', async ({ page, team, mode }) => {
  test.skip(mode !== 'mock', 'mock data only')
  await team.as('admin')
  await page.addInitScript(() => sessionStorage.setItem('e2e-decision-rerun', '1'))
  await connectMock(page, team.workspaceId)
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  await page.getByRole('link', { name: /Redesign the policy library empty state/ }).click()
  await openPullTab(page, 'Pipeline')
  await expect(page.getByRole('heading', { name: 'Security scan: needs review' })).toBeVisible()
  const scan = page.getByRole('region', { name: 'Security scan' })
  await expect(scan.getByRole('button', { name: 'View log for Scan' })).toBeVisible()
})

test('says a scan started before the pull request was opened @regression', async ({ page, team, mode }) => {
  test.skip(mode !== 'mock', 'mock data only')
  await page.addInitScript(() => window.sessionStorage.setItem('mock-scenario:scans', 'opened-later'))
  await team.as('admin')
  await connectMock(page, team.workspaceId)
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  await page.getByRole('link', { name: /Redesign the policy library empty state/ }).click()
  await openPullTab(page, 'Pipeline')
  await expect(page.getByText('This scan started before the pull request was opened. Push a new commit to scan again.')).toBeVisible()
  await expect(page.getByText(/target branch changed/)).toBeHidden()
})
