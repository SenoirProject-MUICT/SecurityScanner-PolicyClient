import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: deep links', () => {
  test('?settings=appearance selects Appearance @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })
    await expect(settingsTab(page, 'Appearance')).toHaveAttribute('aria-selected', 'true')
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'Appearance' })).toBeVisible()
  })

  test('an unknown or hidden section falls back to Account and never shows Administration @regression', async ({ page }) => {
    for (const value of ['bogus', 'github', 'admin-flags']) {
      const { workspaceId } = await openMockWorkspace(page, { path: `?settings=${value}`, shell: false })
      await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
      await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
      await expect(settingsTabs(page)).not.toContainText('Administration')
    }
  })

  test('shows only personal and Zentra sections without workspace GitHub @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(settingsTabs(page).getByRole('tab')).toHaveText(['Account', 'Security', 'Deleted workspaces', 'Appearance', 'Notifications', 'What’s new', 'About'])
  })
})
