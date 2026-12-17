import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, quickSettingsButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The profile menu is drawn by the mock client.')

test.describe('App settings entry', () => {
  test('is reached from the Settings overlay (About) and keeps the Account section reachable @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)

    await quickSettingsButton(page).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByRole('tab', { name: 'About' }).click()
    await dialog.getByRole('link', { name: 'Open GitHub and update settings' }).click()

    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/app-settings$`))
    await expect(page.getByRole('heading', { level: 1, name: 'App settings', exact: true })).toBeVisible()
    await expect(page.locator('.workspace-breadcrumb')).toContainText('App settings')

    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Account', exact: true }).click()

    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/app-settings\\?settings=account$`))
    await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
  })
})
