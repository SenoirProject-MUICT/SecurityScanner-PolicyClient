import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { accountButton, destinations, navLink, sidebarToggle } from '../support/sidebar'

// Tagged @mobile, so these run in the 360px projects.
test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

test.describe('Phone drawer', () => {
  test('shows every destination without scrolling @mobile @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    for (const { name } of destinations) await expect(navLink(page, name)).toBeInViewport({ ratio: 1 })
  })

  test('closes after going somewhere @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await navLink(page, 'Code review').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Code review' })).toBeVisible()
  })

  test('holds the account menu, and Escape closes the menu before the drawer @mobile @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await accountButton(page).press('Enter')
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Manage workspaces' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden()
    await expect(accountButton(page)).toBeFocused()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('does not make the page scroll sideways @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
