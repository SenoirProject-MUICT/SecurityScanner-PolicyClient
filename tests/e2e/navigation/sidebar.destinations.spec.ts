import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { accountButton, destinations, navLink, sidebarNav } from '../support/sidebar'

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
    await expect(group('GitHub')).toHaveText(['Code review'])
    await expect(group('Workspace')).toHaveText(['Team', 'Settings'])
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

test.describe('Account menu in the sidebar footer', () => {
  test('offers workspaces, account settings, appearance and sign out @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await accountButton(page).click()
    await expect(page.getByRole('link', { name: 'Manage workspaces' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Switch to (light|dark) mode/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await page.getByRole('link', { name: 'Account settings' }).click()
    await expect(page).toHaveURL(/\/settings$/)
  })

  test('signs the user out @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await accountButton(page).click()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })
})
