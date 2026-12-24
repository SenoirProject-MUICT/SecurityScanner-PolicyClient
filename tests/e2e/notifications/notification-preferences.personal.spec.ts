import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { clearMockFlag, focusByKeyboard, mockFlag, PREFERENCES_KEY, readLocal } from '../support/notification-settings'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The screen is exercised through the mock client; the backend has its own tests.')

const appSwitch = (page: import('@playwright/test').Page) => settingsDialog(page).getByRole('switch', { name: 'App notifications' })
const workspaceSwitch = (page: import('@playwright/test').Page) => settingsDialog(page).getByRole('switch', { name: 'Workspace notifications' })
const save = (page: import('@playwright/test').Page) => settingsDialog(page).getByRole('button', { name: 'Save changes' })

async function open(page: import('@playwright/test').Page) {
  await openMockWorkspace(page, { path: '?settings=notifications', shell: false })
  await expect(appSwitch(page)).toBeVisible()
}

test.describe('Settings > Notifications: personal preferences', () => {
  test('shows the three categories; Account & security is permanent text, not a switch @smoke', async ({ page }) => {
    await open(page)
    await expect(appSwitch(page)).toBeChecked()
    await expect(workspaceSwitch(page)).toBeChecked()
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Account & security', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Always on')).toBeVisible()
    await expect(dialog.getByRole('switch')).toHaveCount(2)
    await expect(save(page)).toBeDisabled()
  })

  test('shows a loading placeholder first, then the values @regression', async ({ page }) => {
    await mockFlag(page, 'mock-delay:notification-preferences', '800')
    await openMockWorkspace(page, { path: '?settings=notifications', shell: false })
    await expect(settingsDialog(page).getByText('Loading notification settings')).toBeVisible()
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'Notifications' })).toBeVisible()
    await expect(appSwitch(page)).toBeVisible()
  })

  test('Save sends both choices, says Saved and survives a reload @regression', async ({ page }) => {
    await open(page)
    await appSwitch(page).click()
    await expect(save(page)).toBeEnabled()
    await save(page).click()
    await expect(settingsDialog(page).getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await expect(save(page)).toBeDisabled()
    expect(await readLocal(page, PREFERENCES_KEY)).toMatchObject({ 'mock-e2e-admin': { app: false, workspace: true } })
    await page.reload()
    await expect(appSwitch(page)).not.toBeChecked()
    await expect(workspaceSwitch(page)).toBeChecked()
  })

  test('Cancel restores the last saved values @regression', async ({ page }) => {
    await open(page)
    await workspaceSwitch(page).click()
    await expect(workspaceSwitch(page)).not.toBeChecked()
    await settingsDialog(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(workspaceSwitch(page)).toBeChecked()
    await expect(save(page)).toBeDisabled()
  })

  test('saving freezes the form and cannot be submitted twice @regression', async ({ page }) => {
    await mockFlag(page, 'mock-delay:notification-preferences-save', '1200')
    await open(page)
    await appSwitch(page).click()
    await save(page).click()
    await expect(settingsDialog(page).getByRole('status').filter({ hasText: 'Saving' })).toBeVisible()
    await expect(appSwitch(page)).toBeDisabled()
    await expect(settingsDialog(page).getByRole('button', { name: /Saving/ })).toBeDisabled()
    await expect(settingsDialog(page).getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  })

  test('a failed save keeps the draft and Retry saves it @regression', async ({ page }) => {
    await mockFlag(page, 'mock-fail:notification-preferences-save')
    await open(page)
    await appSwitch(page).click()
    await save(page).click()
    const alert = settingsDialog(page).getByRole('alert')
    await expect(alert).toContainText('Couldn’t save')
    await expect(appSwitch(page)).not.toBeChecked()
    await clearMockFlag(page, 'mock-fail:notification-preferences-save')
    await settingsDialog(page).getByRole('button', { name: 'Retry' }).click()
    await expect(settingsDialog(page).getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await expect(alert).toBeHidden()
  })

  test('a failed read shows Retry and no guessed values @regression', async ({ page }) => {
    await mockFlag(page, 'mock-fail:notification-preferences')
    await openMockWorkspace(page, { path: '?settings=notifications', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('alert')).toContainText('Couldn’t load your notification settings')
    await expect(dialog.getByRole('switch')).toHaveCount(0)
    await clearMockFlag(page, 'mock-fail:notification-preferences')
    await dialog.getByRole('button', { name: 'Retry' }).click()
    await expect(appSwitch(page)).toBeChecked()
  })

  test('leaving with unsaved edits asks first @regression', async ({ page }) => {
    await open(page)
    await appSwitch(page).click()
    await settingsDialog(page).getByRole('tab', { name: 'About' }).click()
    const ask = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await expect(ask).toBeVisible()
    await ask.getByRole('button', { name: 'Keep editing' }).click()
    await expect(appSwitch(page)).not.toBeChecked()
  })

  test('each category has a tooltip that opens from the keyboard @a11y', async ({ page }) => {
    await open(page)
    const tip = settingsDialog(page).getByRole('button', { name: 'About Workspace notifications' })
    await focusByKeyboard(page, tip)
    await expect(page.getByRole('tooltip').filter({ hasText: 'invitations, role changes' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('tooltip').filter({ hasText: 'invitations, role changes' })).toBeHidden()
    await expect(settingsDialog(page)).toBeVisible()
  })

  test('Settings search finds the notification rows @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=about', shell: false })
    const search = page.getByRole('combobox', { name: 'Search settings' })
    await search.fill('account & sec')
    await expect(page.getByRole('option', { name: 'Account & security, Notifications' })).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'Notifications' })).toBeVisible()
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`every control is named in ${theme} @a11y`, async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await open(page)
      const unnamed = await settingsDialog(page).locator('button, input, [role="switch"]').evaluateAll((nodes) => nodes
        .filter((node) => (node as HTMLElement).offsetParent !== null)
        .filter((node) => {
          const element = node as HTMLInputElement
          return !(element.getAttribute('aria-label') || element.getAttribute('aria-labelledby') || element.labels?.length || element.textContent?.trim())
        }).map((node) => (node as HTMLElement).outerHTML.slice(0, 100)))
      expect(unnamed).toEqual([])
    })
  }
})

test.describe('Settings > Notifications on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('fits 390px, keeps 44px targets and opens a tooltip by tap @mobile', async ({ page }) => {
    await open(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect((await settingsDialog(page).getByRole('button', { name: 'About App notifications' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    const row = settingsDialog(page).locator('[data-notification-row="app"]')
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await settingsDialog(page).getByRole('button', { name: 'About App notifications' }).tap()
    await expect(page.getByRole('tooltip').filter({ hasText: 'new version is available' })).toBeVisible()
  })
})
