import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: search', () => {
  test('finds Password, opens it, focuses its control and flashes the row @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=about', shell: false })
    const search = page.getByRole('combobox', { name: 'Search settings' })
    await search.fill('pass')
    await expect(page.getByRole('option', { name: 'Password, Account' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: /result/ })).toContainText('1 result')
    await page.keyboard.press('Enter')
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'Account' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Change password' })).toBeFocused()
    await expect(page.locator('#settings-row-password')).toHaveClass(/is-flash/)
  })

  test('says when nothing matches; Escape clears first, then closes @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const search = page.getByRole('combobox', { name: 'Search settings' })
    await search.fill('zzz')
    await expect(settingsDialog(page).getByText('No settings match ‘zzz’').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(search).toHaveValue('')
    await expect(settingsDialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toBeHidden()
  })
})
