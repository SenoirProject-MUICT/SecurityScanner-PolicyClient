import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { destinations, navLink, sidebarToggle, tooltip, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

const sidebar = '[data-slot="sidebar"][data-state]'

test.describe('Collapsing to icons', () => {
  test('toggles from the top bar button and from the keyboard shortcut @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await expect(page.locator(sidebar)).toHaveAttribute('data-state', 'collapsed')
    await page.keyboard.press('ControlOrMeta+b')
    await expect(page.locator(sidebar)).toHaveAttribute('data-state', 'expanded')
  })

  test('keeps every link named and the current page announced @a11y @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/repositories' })
    await sidebarToggle(page).click()
    for (const { name } of destinations) await expect(navLink(page, name)).toBeVisible()
    await expect(navLink(page, 'Code review')).toHaveAttribute('aria-current', 'page')
  })

  test('names an icon in a tooltip when it gets keyboard focus @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await navLink(page, 'Code review').focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(navLink(page, 'Code review')).toBeFocused()
    await expect(tooltip(page, 'Code review')).toBeVisible()
  })

  test('names the icon-only controls on hover @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await workspaceMenuButton(page).hover()
    await expect(tooltip(page, 'E2E workspace')).toBeVisible()
    await page.getByRole('button', { name: 'Search policies' }).hover()
    await expect(tooltip(page, 'Search')).toBeVisible()
    await page.getByRole('button', { name: 'New policy' }).hover()
    await expect(tooltip(page, 'New policy')).toBeVisible()
  })
})
