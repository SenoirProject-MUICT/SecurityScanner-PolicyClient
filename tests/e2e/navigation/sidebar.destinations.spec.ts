import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { destinations, menuItem, navLink, profileMenuButton, sidebarNav, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

test.describe('Sidebar destinations', () => {
  test('lists every destination in order @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(sidebarNav(page).getByRole('link')).toHaveText(destinations.map((item) => item.name))
  })

  test('groups destinations under named headings @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    const group = (name: string) => sidebarNav(page).getByRole('list', { name }).getByRole('link')
    await expect(group('Library')).toHaveText(['Policies', 'Labels', 'Draft with AI'])
    await expect(group('GitHub')).toHaveText(['Repository', 'Security reviews', 'Training data'])
    // Members and Settings live in Workspace settings now, reached from the workspace menu.
    await expect(sidebarNav(page).getByRole('list', { name: 'Workspace' })).toHaveCount(0)
  })

  test('opens each destination and marks only that one as current @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    for (const { name, path } of [...destinations.slice(1), destinations[0]]) {
      await navLink(page, name).click()
      await expect(page).toHaveURL(path)
      await expect(navLink(page, name)).toHaveAttribute('aria-current', 'page')
      await expect(sidebarNav(page).locator('[aria-current="page"]')).toHaveCount(1)
    }
  })
})

test.describe('Section headers', () => {
  const library = (page: import('@playwright/test').Page) => sidebarNav(page).getByRole('button', { name: 'Library' })

  test('collapses a section and remembers it after a reload @regression @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(library(page)).toHaveAttribute('aria-expanded', 'true')
    await library(page).click()
    await expect(library(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(navLink(page, 'Policies')).toBeHidden()
    await page.reload()
    await expect(library(page)).toHaveAttribute('aria-expanded', 'false')
    await library(page).click()
    await expect(navLink(page, 'Policies')).toBeVisible()
  })

  test('keeps every destination reachable when the sidebar is icons only @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await library(page).click()
    await page.getByRole('button', { name: 'Toggle sidebar' }).click()
    for (const { name } of destinations) await expect(navLink(page, name)).toBeVisible()
  })
})

test.describe('Workspace menu', () => {
  test('offers workspace actions and the switch list, not personal actions @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await workspaceMenuButton(page).click()
    await expect(page.getByRole('menuitemradio', { name: 'E2E workspace' })).toHaveAttribute('aria-checked', 'true')
    await expect(menuItem(page, 'Settings')).toBeVisible()
    await expect(menuItem(page, 'Invite people')).toBeVisible()
    await expect(menuItem(page, 'All workspaces')).toBeVisible()
    // The person's own actions live in the profile menu now.
    await expect(menuItem(page, 'Account settings')).toHaveCount(0)
    await expect(menuItem(page, 'Sign out')).toHaveCount(0)
    await menuItem(page, 'Settings').click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management`))
  })

  test('signs the user out from the profile menu @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await profileMenuButton(page).click()
    await menuItem(page, 'Sign out').click()
    await expect(page).toHaveURL(/\/login$/)
  })
})
