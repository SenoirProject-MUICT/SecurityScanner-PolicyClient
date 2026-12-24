import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Account settings run against the mock auth.')

test.describe('Settings overlay: unsaved Account edits', () => {
  test('Escape asks first; Keep editing keeps the value, Discard closes @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const name = page.getByLabel('Name', { exact: true })
    await name.fill('Alex Edited')
    // Escape inside the field reverts the field (existing behaviour); with focus elsewhere it closes Settings.
    await settingsDialog(page).getByRole('heading', { level: 2, name: 'Account' }).click()
    await page.keyboard.press('Escape')

    const ask = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await expect(ask).toBeVisible()
    await ask.getByRole('button', { name: 'Keep editing' }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await expect(name).toHaveValue('Alex Edited')

    await page.keyboard.press('Escape')
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click()
    await expect(settingsDialog(page)).toBeHidden()
  })

  test('switching section with unsaved edits asks as well @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await page.getByLabel('Name', { exact: true }).fill('Alex Edited')
    await settingsDialog(page).getByRole('tab', { name: 'About' }).click()
    await expect(page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).toBeVisible()
  })

  test('the last row (Sign out) is reachable by scrolling the content area @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 500 })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const signOut = settingsDialog(page).getByRole('button', { name: 'Sign out', exact: true })
    await signOut.scrollIntoViewIfNeeded()
    await expect(signOut).toBeInViewport()
  })
})
