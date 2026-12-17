import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu, tooltip } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

const dark = (page: import('@playwright/test').Page) => page.locator('html')

test.describe('Quick settings popover', () => {
  test('opens from the gear with Appearance and Settings @smoke @a11y', async ({ page }) => {
    await openMockWorkspace(page, { theme: 'light' })
    const gear = quickSettingsButton(page)
    await expect(gear).toHaveAttribute('aria-haspopup', 'menu')
    await gear.click()
    const menu = quickSettingsMenu(page)
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('group', { name: 'Appearance' }).getByRole('menuitemradio')).toHaveText(['Light', 'Dark', 'System'])
    await expect(menu.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible()
  })

  test('changes the theme, closes and returns focus to the gear @regression @a11y', async ({ page }) => {
    await openMockWorkspace(page, { theme: 'light' })
    await quickSettingsButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitemradio', { name: 'Light' })).toBeChecked()
    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await expect(dark(page)).toHaveClass(/dark/)
    await expect(quickSettingsMenu(page)).toBeHidden()
    await expect(quickSettingsButton(page)).toBeFocused()

    await page.reload()
    await expect(dark(page)).toHaveClass(/dark/)
    await quickSettingsButton(page).click()
    await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeChecked()
  })

  test('Escape closes it without changing the theme @a11y @regression', async ({ page }) => {
    await openMockWorkspace(page, { theme: 'light' })
    await quickSettingsButton(page).click()
    await page.keyboard.press('Escape')
    await expect(quickSettingsMenu(page)).toBeHidden()
    await expect(quickSettingsButton(page)).toBeFocused()
    await expect(dark(page)).not.toHaveClass(/dark/)
  })

  test('Settings opens the Settings overlay @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
    await expect(quickSettingsMenu(page)).toBeHidden()
  })

  test('the gear shows a tooltip on focus @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await page.keyboard.press('Tab')
    await quickSettingsButton(page).focus()
    await expect(tooltip(page, 'Quick settings')).toBeVisible()
  })

  test('shows no movement for someone who asked for reduced motion @a11y', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openMockWorkspace(page)
    await quickSettingsButton(page).click()
    const menu = quickSettingsMenu(page)
    await expect(menu).toBeVisible()
    await expect.poll(() => menu.evaluate((element) => getComputedStyle(element).transform)).toBe('none')
  })
})
