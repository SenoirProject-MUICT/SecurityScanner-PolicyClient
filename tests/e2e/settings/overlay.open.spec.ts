import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, quickSettingsButton, quickSettingsMenu } from '../support/sidebar'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: opening and closing', () => {
  test('the gear opens Settings on Account; Escape closes it, drops the param and focuses the gear @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()

    await expect(settingsDialog(page)).toBeVisible()
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))

    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
    await expect(quickSettingsButton(page)).toBeFocused()
  })

  test('Account in the profile menu opens the same overlay @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await profileMenuButton(page).click()
    await page.getByRole('menuitem', { name: 'Account', exact: true }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await page.getByRole('button', { name: 'Close settings' }).click()
    await expect(settingsDialog(page)).toBeHidden()
    await expect(profileMenuButton(page)).toBeFocused()
  })

  test('Cmd/Ctrl + , opens it at the last section @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.keyboard.press('ControlOrMeta+,')
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await settingsTab(page, 'About').click()
    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toBeHidden()
    await expect(page).not.toHaveURL(/settings=/)
    await page.keyboard.press('ControlOrMeta+,')
    await expect(settingsTab(page, 'About')).toHaveAttribute('aria-selected', 'true')
  })
})
