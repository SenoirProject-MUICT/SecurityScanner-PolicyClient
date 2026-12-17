import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu } from '../support/sidebar'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay on All workspaces', () => {
  test('the gear opens it on the workspace list and ?settings=about opens About @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.goto('/')
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await expect(page).toHaveURL(/\/\?settings=account$/)

    await page.goto('/?settings=about')
    await expect(settingsTab(page, 'About')).toHaveAttribute('aria-selected', 'true')
  })
})
