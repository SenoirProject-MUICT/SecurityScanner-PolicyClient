import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Unsaved guard is tested against mocked platform endpoints.')

test.describe('Administration: Rate limits unsaved changes guard', () => {
  test('switching section prompts Discard unsaved changes and Keep editing preserves value @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const dialog = settingsDialog(page)
    const emailInput = dialog.getByLabel('Failed sign-ins per email')
    await emailInput.fill('7')

    await settingsTab(page, 'Platform owner').click()
    const alert = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await expect(alert).toBeVisible()

    await alert.getByRole('button', { name: 'Keep editing' }).click()
    await expect(alert).toBeHidden()
    await expect(emailInput).toHaveValue('7')

    await settingsTab(page, 'Platform owner').click()
    await page.getByRole('alertdialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).click()
    await expect(dialog.getByRole('heading', { level: 2, name: 'Platform owner' })).toBeVisible()
  })
})
