import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import type { Page } from '@playwright/test'

async function openMockPull(page: Page, workspaceId: string, title: string) {
  await page.goto(`/${workspaceId}/repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await page.getByRole('link').filter({ hasText: title.startsWith('Rotate') ? 'infra-config' : 'payments-api' }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible()
}

test.describe('Pull requests in mock mode', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('authorize, close and reopen without a backend @smoke', async ({ page, team }) => {
    await team.as('admin')
    await openMockPull(page, team.workspaceId, 'Rotate staging database credentials')
    await expect(page.getByRole('region', { name: 'Checks' })).toContainText('Checks passed')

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

    await expect(page.getByRole('region', { name: 'Checks' })).toContainText('In progress')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('keeps the branch icon at full width beside a long branch name @mobile @regression', async ({ page, team }) => {
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()

    const card = page.getByRole('link').filter({ hasText: 'Add per-customer rate limiting' })
    await expect(card).toBeVisible()

    // Stretch the source branch text on the rendered card to simulate a very long branch name.
    await card.evaluate((el) => {
      const icon = el.querySelector('svg.lucide-git-branch')
      const branchLabel = icon?.nextElementSibling
      if (branchLabel) {
        branchLabel.textContent = 'feature/very-long-unbroken-branch-name-for-rate-limiting-across-multiple-regions → main'
      }
    })

    const iconBox = await card.locator('svg.lucide-git-branch').boundingBox()
    expect(iconBox).not.toBeNull()
    expect(iconBox!.width).toBeGreaterThanOrEqual(13)
  })
})
