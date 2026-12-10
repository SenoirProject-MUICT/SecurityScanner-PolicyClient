import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { menuItem, navLink, sidebarNav, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

test.describe('Workspace menu by keyboard', () => {
  test('closes on Escape and returns focus to its button @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await workspaceMenuButton(page).press('Enter')
    await expect(page.getByRole('menuitemradio', { name: 'E2E workspace' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menuItem(page, 'Manage workspaces')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(workspaceMenuButton(page)).toBeFocused()
  })

  test('closes when focus tabs out of it @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await workspaceMenuButton(page).press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })
})

test.describe('Keyboard navigation', () => {
  test('shows a focus ring on a destination and opens it with Enter @a11y @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await navLink(page, 'Team').focus()
    // The section header sits between the two destinations, and is a button of its own.
    await page.keyboard.press('Shift+Tab')
    await expect(sidebarNav(page).getByRole('button', { name: 'Workspace' })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(navLink(page, 'Code review')).toBeFocused()
    await expect(navLink(page, 'Code review')).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/repositories$/)
  })
})
