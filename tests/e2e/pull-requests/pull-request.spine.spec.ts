import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { connectMock } from '../support/mock-pull'

test.skip(({ mode }) => mode !== 'mock', 'mock data only')

async function openFailing(page: import('@playwright/test').Page, workspaceId: string) {
  await connectMock(page, workspaceId)
  await page.goto(`/${workspaceId}/repositories`)
  await page.getByRole('link').filter({ hasText: 'Expire stale sessions on the client' }).click()
  await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()
}

test.describe('Pull request lifecycle spine', () => {
  test('lists Opened, Checks, Review and Merge with what holds the pull request @smoke', async ({ page, team }) => {
    await team.as('admin')
    await openFailing(page, team.workspaceId)

    const spine = page.getByRole('list', { name: 'Pull request progress' })
    await expect(spine.getByRole('listitem')).toHaveText([/^Opened/, /^Checks/, /^Review/, /^Merge/])
    await expect(spine.getByRole('listitem').nth(0)).toContainText('alex-morgan')
    await expect(spine.getByRole('listitem').nth(0)).toContainText('fix/session-expiry')
    await expect(spine.getByRole('listitem').nth(1)).toContainText('Unit tests failed')
    await expect(spine.getByRole('listitem').nth(3)).toContainText('Not ready: Unit tests failed')
    // Scanner data does not exist yet, so the step is not shown and nothing is invented.
    await expect(spine.getByText('Security scan')).toHaveCount(0)
    // Merge and Close stay person-started actions inside the Merge step.
    await expect(spine.getByRole('listitem').nth(3).getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
    // Tabs sit to the right of the spine.
    const spineBox = (await spine.boundingBox())!
    const tabsBox = (await page.getByRole('tablist').boundingBox())!
    expect(tabsBox.x).toBeGreaterThan(spineBox.x + spineBox.width - 1)
  })

  test('the Checks step opens the Pipeline tab @regression', async ({ page, team }) => {
    await team.as('admin')
    await openFailing(page, team.workspaceId)
    await page.getByRole('list', { name: 'Pull request progress' }).getByRole('button', { name: 'See in Pipeline' }).click()
    await expect(page.getByRole('tab', { name: /^Pipeline\b/ })).toHaveAttribute('aria-selected', 'true')
  })

  test('phone: folds into a Next step line that opens the steps @mobile @a11y', async ({ page, team }) => {
    await team.as('admin')
    await openFailing(page, team.workspaceId)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    const next = page.getByRole('button', { name: /^Next:/ })
    await expect(next).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('list', { name: 'Pull request progress' })).toBeHidden()
    await next.click()
    await expect(next).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('list', { name: 'Pull request progress' }).getByRole('listitem')).toHaveCount(4)
  })

  test('phone: a closed pull request shows its outcome, not a leftover check @mobile @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.getByRole('link').filter({ hasText: 'infra-config' }).click()
    await page.getByRole('button', { name: 'Closed' }).click()
    await page.getByRole('link').filter({ hasText: 'Pin terraform provider versions' }).click()
    await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()

    const summary = page.getByRole('button', { name: /Closed without merging/ })
    await expect(summary).toBeVisible()
    await expect(page.getByRole('button', { name: /^Next:/ })).toHaveCount(0)
  })
})
