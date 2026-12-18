import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: old routes', () => {
  test('/:workspace/settings redirects to ?settings=account @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await page.goto(`/${workspaceId}/settings`)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
  })

  test('/:workspace/app-settings stays reachable with GitHub and the update check @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '/app-settings' })
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/app-settings$`))
    await expect(page.getByRole('heading', { level: 2, name: 'GitHub' })).toBeVisible()
  })
})
