import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu } from '../support/sidebar'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: history', () => {
  test('browser back closes it and stays on the same page @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '/policies' })
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await page.goBack()
    await expect(settingsDialog(page)).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
  })

  test('browser Back keeps an Account draft until discarded @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '/policies' })
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    const name = settingsDialog(page).getByLabel('Name', { exact: true })
    await name.fill('Alex Edited')

    const confirmation = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await page.goBack()
    await expect(confirmation).toBeVisible()
    await confirmation.getByRole('button', { name: 'Keep editing' }).click()
    await expect(confirmation).toBeHidden()
    await expect(name).toHaveValue('Alex Edited')

    await page.goBack()
    await confirmation.getByRole('button', { name: 'Discard changes' }).click()
    await expect(settingsDialog(page)).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
  })

  test('closing after a deep link drops the param without adding a history entry @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '/policies?settings=about', shell: false })
    const before = await page.evaluate(() => history.length)
    await page.getByRole('button', { name: 'Close settings' }).click()
    await expect(settingsDialog(page)).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
    expect(await page.evaluate(() => history.length)).toBe(before)
  })

  test('closing after a deep link and a tab switch still adds no history entry @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '/policies?settings=about', shell: false })
    const before = await page.evaluate(() => history.length)
    await settingsDialog(page).getByRole('tab', { name: 'Appearance' }).click()
    await expect(page).toHaveURL(/settings=appearance/)
    await page.getByRole('button', { name: 'Close settings' }).click()
    await expect(settingsDialog(page)).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
    expect(await page.evaluate(() => history.length)).toBe(before)
  })
})
