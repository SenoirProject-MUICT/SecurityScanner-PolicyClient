import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'GitHub App replace is tested against mocked platform endpoints.')

test.describe('Administration: replace GitHub App', () => {
  test('Replace opens alertdialog with Cancel focused, requires exact slug match, and sends confirmSlug @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, {
      githubManifest: () => ({ status: 200, body: { postUrl: '', manifest: {} } }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Replace GitHub App…' }).click()

    const alert = page.getByRole('alertdialog', { name: 'Replace the GitHub App?' })
    await expect(alert).toBeVisible()
    await expect(alert.getByRole('button', { name: 'Cancel' })).toBeFocused()

    const replaceButton = alert.getByRole('button', { name: 'Replace GitHub App' })
    await expect(replaceButton).toBeDisabled()

    const confirmInput = alert.getByLabel(/Type zentra-acme-security to confirm/)
    await confirmInput.fill('zentra-acme')
    await expect(replaceButton).toBeDisabled()

    await confirmInput.fill('zentra-acme-security')
    await expect(replaceButton).toBeEnabled()

    await replaceButton.click()
    await expect.poll(() => calls.githubManifests.length).toBe(1)
    expect(calls.githubManifests[0]).toMatchObject({ replace: true, confirmSlug: 'zentra-acme-security' })
  })

  test('server_settings disables Replace and shows the reason text @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: { source: 'server_settings', canReplace: false },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText(/GITHUB_APP_ID/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Replace GitHub App…' })).toBeDisabled()
  })
})
