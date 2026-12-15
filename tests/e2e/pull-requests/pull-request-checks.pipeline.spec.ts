import { expect, test } from '../support/fixtures'
import { openPull, openPullFromList } from '../support/mock-pull'

test.describe('Checks pipeline', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('shows stages left to right with the status in words @a11y @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPull(page, team.workspaceId)
    const rail = page.getByRole('group', { name: 'Checks in start order' })
    await expect(rail.getByRole('group', { name: /^CI, 3 checks$/ })).toBeVisible()
    await expect(rail.getByRole('button', { name: /^Lint and build, Successful, 1m 14s/ })).toContainText('Successful · 1m 14s')
    await expect(page.getByRole('status').filter({ hasText: 'Passed' })).toBeVisible()
  })

  test('moves between checks with the arrow keys and opens the detail with Enter @a11y', async ({ page, team }) => {
    await team.as('admin')
    await openPull(page, team.workspaceId)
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

  test('a running check is told in words and in the strip on a phone @mobile', async ({ page, team }) => {
    await team.as('admin')
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting')
    await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible()
    await expect(page.getByRole('img', { name: /CI: .*in progress/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Unit tests, In progress/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
