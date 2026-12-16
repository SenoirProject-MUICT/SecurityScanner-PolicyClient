import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, quickSettingsButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The profile menu is drawn by the mock client.')

test.describe('App settings entry', () => {
  test('opens from Quick settings with its breadcrumb and keeps Account settings reachable @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)

    await quickSettingsButton(page).click()
    await page.getByRole('menuitem', { name: 'App settings' }).click()

    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/app-settings$`))
    await expect(page.getByRole('heading', { level: 1, name: 'App settings', exact: true })).toBeVisible()
    await expect(page.locator('.workspace-breadcrumb')).toContainText('App settings')

    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Account settings' }).click()

    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/settings$`))
    await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
    await expect(page.locator('.workspace-breadcrumb')).toContainText('Account settings')
  })
})
