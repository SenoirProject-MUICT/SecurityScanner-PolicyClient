import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { openPullTab } from '../support/mock-pull'
import type { Page } from '@playwright/test'

async function openMockPull(page: Page, workspaceId: string, title: string) {
  await page.goto(`/${workspaceId}/repositories?view=repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await page.getByRole('link').filter({ hasText: title.startsWith('Rotate') ? 'infra-config' : 'payments-api' }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()
}

test.describe('Pull requests in mock mode', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('authorize, close and reopen without a backend @smoke', async ({ page, team }) => {
    await team.as('admin')
    await openMockPull(page, team.workspaceId, 'Rotate staging database credentials')
    await expect(page.getByRole('region', { name: 'Merge status' })).toContainText('Checks passed')
    await openPullTab(page, 'Pipeline')
    await expect(page.getByRole('region', { name: 'Pipeline' })).toContainText('Passed')

    await page.getByRole('button', { name: 'Authorize GitHub' }).click()
    await page.getByRole('button', { name: 'Close pull request', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Close pull request' }).click()
    await page.locator('#reopen-pull-request').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reopen pull request' }).click()

    await expect(page.locator('#close-pull-request')).toBeVisible()
  })

  test('running checks and actions fit a phone screen @mobile', async ({ page, team }) => {
    await team.as('admin')
    await openMockPull(page, team.workspaceId, 'Add per-customer rate limiting')
    await openPullTab(page, 'Pipeline')

    await expect(page.getByRole('region', { name: 'Pipeline' })).toContainText('In progress')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('keeps a long branch name inside the row on a phone @mobile @regression', async ({ page, team }) => {
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()

    const row = page.getByRole('list', { name: 'Pull requests' }).getByRole('link').filter({ hasText: 'Add per-customer rate limiting' })
    await expect(row).toBeVisible()

    // Stretch the source branch on the rendered row to simulate a very long branch name.
    await row.evaluate((el) => {
      const branch = el.querySelector('span.font-mono')
      if (branch) branch.textContent = 'feature/very-long-unbroken-branch-name-for-rate-limiting-across-multiple-regions'
    })

    const box = await row.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
