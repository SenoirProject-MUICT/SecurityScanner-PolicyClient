import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { destinations, navLink, sidebarToggle, workspaceMenuButton } from '../support/sidebar'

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

  test('opens the workspace menu as a sheet, and Escape closes the sheet before the drawer @mobile @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await workspaceMenuButton(page).press('Enter')
    const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
    await expect(sheet).toBeVisible()
    await page.keyboard.press('Escape')
    // The sheet closes first; the drawer behind it is still there.
    await expect(sheet).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(workspaceMenuButton(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('does not make the page scroll sideways @mobile @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(sidebarToggle(page)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
