import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces, workspaceTable } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

const SAVED = ['workspace', 'acme security', 'iOS release', 'ACME', 'ทีมความปลอดภัย', 'acme.io']
const SHOWN = ['Workspace', 'Acme security', 'iOS release', 'ACME', 'ทีมความปลอดภัย', 'acme.io']

test.describe('workspace names are capitalized for display only', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedMockWorkspaces(page, SAVED.map((name, index) => ({ name, role: 'owner' as const, activityDaysAgo: index + 1 })))
    await page.goto('/')
    await expect(workspaceTable(page)).toBeVisible()
  })

  test('the list shows the first lowercase English letter capitalized and leaves other names as typed @regression', async ({ page }) => {
    await expect(workspaceTable(page).locator('.wsl-name')).toHaveText(SHOWN)
    await expect(page.getByRole('button', { name: 'More actions for Workspace' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open Acme security' })).toBeVisible()
  })

  test('the saved name and search are untouched @regression', async ({ page }) => {
    await page.getByRole('searchbox', { name: 'Search workspaces' }).fill('WORK')
    await expect(workspaceTable(page).locator('.wsl-name')).toHaveText(['Workspace'])
    await page.getByRole('button', { name: 'More actions for Workspace' }).click()
    await page.getByRole('menuitem', { name: 'Open settings' }).click()
    await expect(page.getByLabel('Workspace name', { exact: true })).toHaveValue('workspace')
  })

  test('the sidebar switcher and breadcrumb show the same capitalized name @regression', async ({ page }) => {
    await page.getByRole('button', { name: 'Open Workspace', exact: true }).click()
    await expect(page.getByRole('navigation', { name: /breadcrumb/i }).getByText('Workspace', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Workspace menu, currently Workspace/ })).toBeVisible()
  })
})
