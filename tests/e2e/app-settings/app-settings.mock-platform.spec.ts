import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { connectDialog } from '../support/github'
import { quickSettingsButton, quickSettingsMenu } from '../support/sidebar'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Covers the backend-free local mock; no platform API is intercepted.')

test.describe('GitHub in the backend-free mock', () => {
  test('a local platform owner creates the app from Integrations, sees it refresh in place, and Administration reports Connected only after installation @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    const github = page.getByRole('region', { name: 'GitHub', exact: true })
    await expect(github.getByText('Not connected', { exact: true })).toBeVisible()

    await github.getByRole('button', { name: 'Open GitHub App settings', exact: true }).click()
    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    await connectDialog(page).getByRole('button', { name: 'Register it under an organization instead' }).click()
    await connectDialog(page).getByLabel('Organization name').fill('acme-labs')
    await connectDialog(page).getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect(connectDialog(page)).toHaveCount(0)
    await expect(dialog.getByText('Zentra (acme-labs)').first()).toBeVisible()
    // The App is registered: that is all Administration reports, whoever has or has not installed it.
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()

    // Closing Settings keeps Integrations mounted; its cached status must refresh without a navigation.
    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(github.getByText('Not connected', { exact: true })).toBeVisible()
    await expect(github.getByText('acme-labs', { exact: true })).toHaveCount(0)

    await github.getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    await expect(github.getByText('Connected', { exact: true })).toBeVisible()

    // Installing it in a workspace changes nothing for Administration.
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await settingsDialog(page).getByRole('tab', { name: 'GitHub App', exact: true }).click()
    await expect(settingsDialog(page).getByText('Connected', { exact: true })).toBeVisible()
  })

  test('the old workspace GitHub link reaches Integrations for a workspace owner, while unscoped /app-settings falls back to Account @regression', async ({ page }) => {
    await seedPlatform(page, { owner: false })
    const { workspaceId } = await openMockWorkspace(page, { path: '/app-settings', shell: false })
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=integrations$`))
    await expect(page.getByRole('region', { name: 'GitHub', exact: true })).toBeVisible()

    await page.goto(`/${workspaceId}/app-settings?section=about`)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=about$`))

    // Unscoped /app-settings has no workspace in the URL, so it must not bounce into a previously selected workspace.
    await page.goto('/app-settings')
    await expect(page).toHaveURL(/\/\?settings=account$/)
    await expect(settingsDialog(page).getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
  })
})
