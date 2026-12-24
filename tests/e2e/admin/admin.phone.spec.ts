import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { horizontalOverflow } from '../support/app'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Phone layout is tested against mocked platform endpoints.')

test.describe('Administration: phone layout', () => {
  test('lists Administration rows with trailing text, shows sticky save bar on Rate limits, and navigates back @mobile', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: { checkError: 'Could not check GitHub App health.' },
      owner: {
        owner: { name: 'Mali Srisuk', since: '2026-11-12T00:00:00Z' },
        pendingTransfer: {
          id: 'tr-1',
          toEmail: 'ana.reyes@example.com',
          createdAt: '2026-12-18T09:30:00Z',
          expiresAt: '2026-12-25T09:30:00Z',
        },
      },
    })
    await openMockWorkspace(page, { path: '?settings=', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Administration', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: /App update/ })).toContainText('v1.9.0')
    await expect(dialog.getByRole('button', { name: /GitHub App/ })).toContainText('Problem')
    await expect(dialog.getByRole('button', { name: /Platform owner/ })).toContainText('Pending')

    await dialog.getByRole('button', { name: 'Rate limits', exact: true }).click()
    await expect(dialog.getByRole('heading', { level: 2, name: 'Rate limits' })).toBeVisible()

    await dialog.getByLabel('Failed sign-ins per email').fill('8')
    const saveButton = dialog.getByRole('button', { name: /Save/ })
    await expect(saveButton).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await dialog.getByRole('button', { name: 'Discard' }).click()
    await dialog.getByRole('button', { name: 'Back to settings' }).click()
    await expect(dialog.getByRole('button', { name: 'Rate limits', exact: true })).toBeVisible()
  })
})
