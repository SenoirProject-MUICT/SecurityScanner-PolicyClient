import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu, sidebarToggle } from '../support/sidebar'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay on a phone', () => {
  test('is full screen: list, then a section with Back; browser back returns to the list; × closes @mobile', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()

    const dialog = settingsDialog(page)
    await expect(dialog).toBeVisible()
    const box = (await dialog.boundingBox())!
    const viewport = page.viewportSize()!
    expect(box.width).toBeGreaterThanOrEqual(viewport.width - 1)
    expect(box.height).toBeGreaterThanOrEqual(viewport.height - 1)

    await dialog.getByRole('button', { name: 'Appearance' }).click()
    await expect(dialog.getByRole('heading', { level: 2, name: 'Appearance' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Back to settings' })).toBeVisible()
    await page.goBack()
    await expect(dialog.getByRole('button', { name: 'Appearance' })).toBeVisible()

    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await expect(dialog).toBeHidden()
  })

  test('the Back arrow returns to the list @mobile', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=about', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { level: 2, name: 'About' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Back to settings' }).click()
    await expect(dialog.getByRole('button', { name: 'Appearance' })).toBeVisible()
  })
})
