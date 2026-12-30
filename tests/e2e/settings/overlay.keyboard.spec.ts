import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: keyboard and accessibility', () => {
  test('arrow keys, Home and End move the selected tab; / focuses search @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(settingsTab(page, 'Account')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(settingsTab(page, 'Security')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(settingsTab(page, 'Deleted workspaces')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(settingsTab(page, 'Appearance')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('End')
    await expect(settingsTab(page, 'About')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowUp')
    await expect(settingsTab(page, 'About')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Home')
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('/')
    await expect(page.getByRole('combobox', { name: 'Search settings' })).toBeFocused()
  })

  test('Tab never leaves the dialog @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible()
    await expect(settingsTab(page, 'Appearance')).toBeFocused()
    for (let step = 0; step < 14; step++) {
      await page.keyboard.press('Tab')
      expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true)
    }
  })

  // axe-core is not a dependency of this repo, so the accessibility contract is asserted directly.
  for (const theme of ['light', 'dark'] as const) {
    test(`exposes named dialog, tablist, tabs, panel and close in ${theme} @a11y`, async ({ page }) => {
      await openMockWorkspace(page, { path: '?settings=appearance', theme, shell: false })
      const dialog = settingsDialog(page)
      await expect(dialog.getByRole('tablist', { name: 'Settings sections' })).toBeVisible()
      await expect(dialog.getByRole('tab')).toHaveCount(7)
      await expect(dialog.getByRole('tabpanel')).toHaveAccessibleName('Appearance')
      await expect(dialog.getByRole('button', { name: 'Close settings' })).toBeVisible()
      await expect(dialog.getByRole('combobox', { name: 'Search settings' })).toBeVisible()
      expect(await page.evaluate(() => {
        const ids = [...document.querySelectorAll('[id]')].map((node) => node.id)
        return ids.length - new Set(ids).size
      })).toBe(0)
    })
  }
})
