import { expect, test } from '../support/fixtures'
import { openPull, openPullFromList, openPullTab } from '../support/mock-pull'

test.describe('Checks pipeline', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('shows stages left to right with the status in words @a11y @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPull(page, team.workspaceId)
    await openPullTab(page, 'Pipeline')
    const rail = page.getByRole('group', { name: 'Checks in start order' })
    await expect(rail.getByRole('group', { name: /^CI, 3 checks$/ })).toBeVisible()
    await expect(rail.getByRole('button', { name: /^Lint and build, Successful, 1m 14s/ })).toContainText('Successful · 1m 14s')
    await expect(page.getByRole('status').filter({ hasText: 'Passed' })).toBeVisible()
  })

  test('moves between checks with the arrow keys and opens the detail with Enter @a11y', async ({ page, team }) => {
    await team.as('admin')
    await openPull(page, team.workspaceId)
    await openPullTab(page, 'Pipeline')
    const rail = page.getByRole('group', { name: 'Checks in start order' })
    const nodes = rail.getByRole('button')
    await nodes.first().focus()
    await page.keyboard.press('ArrowDown')
    await expect(nodes.nth(1)).toBeFocused()
    await page.keyboard.press('End')
    await expect(nodes.nth(2)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog').or(page.locator('[data-slot="popover-content"]'))).toContainText('Unit tests')
    await page.keyboard.press('Escape')
    await expect(nodes.nth(2)).toBeFocused()
  })

  test('keeps one check in the Tab order after a long stage is folded again @a11y @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Regenerate the API route table')
    await openPullTab(page, 'Pipeline')
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
    const rail = page.getByRole('group', { name: 'Checks in start order' })
    await rail.getByRole('button', { name: '+4 more' }).click()
    const nodes = rail.getByRole('button', { name: /,\s/ })
    await expect(nodes).toHaveCount(9)
    await nodes.nth(6).focus()
    await expect(rail.locator('button[tabindex="0"]')).toHaveCount(1)

    await rail.getByRole('button', { name: 'Show fewer' }).click()
    await expect(nodes).toHaveCount(5)
    // Some node is still a Tab stop, so keyboard users can reach the rail.
    await expect(rail.locator('button[tabindex="0"]')).toHaveCount(1)
    await page.getByRole('heading', { name: 'Pipeline' }).click()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(rail.locator('button:focus')).toHaveCount(1)
  })

  test('a running check is told in words and in the strip on a phone @mobile', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')
    await openPullTab(page, 'Pipeline')
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
    await expect(page.getByRole('img', { name: /CI: .*in progress/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Unit tests, In progress/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
