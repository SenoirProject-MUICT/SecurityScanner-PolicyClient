import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { sidebarToggle } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

test.describe('Sidebar actions', () => {
  test('opens policy search from the sidebar and returns focus @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    const search = page.getByRole('button', { name: 'Search policies' })
    await expect(search).toHaveCount(1)
    await search.click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(search).toBeFocused()
  })

  test('starts a new policy from any page @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '/workspace-management?section=members' })
    await page.getByRole('button', { name: 'New policy' }).click()
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog).toBeVisible()
    await expect(page).toHaveURL(/\/policies\?new=1$/)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(/\/policies$/)
  })

  test('keeps search in the top bar and the drawer on a phone @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(page.getByRole('button', { name: 'Search policies' })).toBeVisible()
    await sidebarToggle(page).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Search policies' }).click()
    await expect(page.getByRole('combobox')).toBeFocused()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    // The drawer button that opened search is gone, so focus lands on the top bar's one.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Search policies' })).toBeFocused()
  })
})
