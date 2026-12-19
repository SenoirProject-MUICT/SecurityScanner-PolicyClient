import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog, settingsTab } from '../support/settings-overlay'
import { fakePlatformAdmin } from '../support/admin'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: old routes', () => {
  test('/:workspace/settings redirects to ?settings=account @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await page.goto(`/${workspaceId}/settings`)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
  })

  test('legacy app settings links redirect to GitHub App or About and survive reload @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    const { workspaceId } = await openMockWorkspace(page, { path: '/app-settings', shell: false })
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=admin-github$`))
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { level: 2, name: 'GitHub App' })).toBeVisible()
    await page.reload()
    await expect(dialog.getByRole('heading', { level: 2, name: 'GitHub App' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
    await page.goto(`/${workspaceId}/app-settings?section=about`)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=about$`))
    await expect(dialog.getByRole('heading', { name: 'About', exact: true })).toBeVisible()
    await page.goto('/app-settings?section=about')
    await expect(page).toHaveURL(/\/\?settings=about$/)
    await expect(dialog.getByRole('heading', { name: 'About', exact: true })).toBeVisible()
  })
})
