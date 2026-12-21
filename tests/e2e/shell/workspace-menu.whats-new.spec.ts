import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test('the workspace menu lists Settings, What’s new, Switch workspace, All workspaces in order @smoke @regression', async ({ page }) => {
  await openMockWorkspace(page)
  await workspaceMenuButton(page).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /What’s new/ })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /App settings/ })).toHaveCount(0)

  const y = async (locator: ReturnType<typeof menu.locator>) => (await locator.boundingBox())!.y
  const settings = await y(menu.getByRole('menuitem', { name: 'Settings', exact: true }))
  const news = await y(menu.getByRole('menuitem', { name: /What’s new/ }))
  const switcher = await y(menu.getByText('Switch workspace', { exact: true }))
  const all = await y(menu.getByRole('menuitem', { name: 'All workspaces' }))
  expect([settings, news, switcher, all]).toEqual([settings, news, switcher, all].toSorted((a, b) => a - b))
})

test('What’s new opens the release notes from the workspace menu @regression', async ({ page }) => {
  await openMockWorkspace(page)
  await workspaceMenuButton(page).click()
  await page.getByRole('menuitem', { name: /What’s new/ }).click()
  await expect(page.getByRole('dialog', { name: 'What’s new' })).toContainText('No release notes are available here yet.')
})
