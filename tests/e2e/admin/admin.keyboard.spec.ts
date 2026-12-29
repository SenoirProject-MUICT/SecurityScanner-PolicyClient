import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Keyboard and accessibility checks run on the mock client.')

test.describe('Administration: keyboard and accessibility', () => {
  test('Escape in Replace GitHub App closes only the confirmation dialog, not Settings @a11y', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    const trigger = dialog.getByRole('button', { name: 'Replace GitHub App…' })
    await trigger.click()

    const alert = page.getByRole('alertdialog', { name: 'Replace the GitHub App?' })
    await expect(alert).toBeVisible()
    await expect(alert.getByRole('button', { name: 'Cancel' })).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(alert).toBeHidden()
    await expect(dialog).toBeVisible()
    await expect(trigger).toBeFocused()
  })

  test('each Administration page has one H2 heading and labelled sections in light and dark mode @a11y', async ({ page }) => {
    await fakePlatformAdmin(page)
    for (const theme of ['light', 'dark'] as const) {
      await openMockWorkspace(page, { path: '?settings=admin-update', theme, shell: false })
      for (const [tabName, heading] of [
        ['App update', 'App update'],
        ['GitHub App', 'GitHub App'],
        ['Rate limits', 'Rate limits'],
        ['Announcements', 'Announcements'],
        ['Platform owner', 'Platform owner'],
      ] as const) {
        await settingsDialog(page).getByRole('tab', { name: new RegExp(`^${tabName}`) }).click()
        const panel = settingsDialog(page).getByRole('tabpanel')
        await expect(panel.getByRole('heading', { level: 2 })).toHaveCount(1)
        await expect(panel.getByRole('heading', { level: 2, name: heading, exact: true })).toBeVisible()
      }
    }
  })
})
