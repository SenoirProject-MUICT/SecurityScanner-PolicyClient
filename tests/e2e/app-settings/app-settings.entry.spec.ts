import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton } from '../support/sidebar'
import { fakePlatformAdmin } from '../support/admin'

test.skip(({ mode }) => mode !== 'mock', 'The Settings menu is drawn by the mock client.')

test.describe('Installation settings entry', () => {
  test('finds GitHub in Settings search and keeps Account in that same dialog @smoke', async ({ page }) => {
    await fakePlatformAdmin(page)
    const { workspaceId } = await openMockWorkspace(page, { path: '/policies' })

    await quickSettingsButton(page).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    const search = dialog.getByRole('combobox', { name: 'Search settings' })
    await search.fill('workspace installation')
    await search.press('ArrowDown')
    await search.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies\\?settings=admin-github$`))
    await expect(dialog.getByRole('heading', { name: 'GitHub App', exact: true })).toBeVisible()
    await expect(dialog.getByText('This workspace', { exact: true })).toBeVisible()
    await dialog.getByRole('tab', { name: 'Account', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies\\?settings=account$`))
    await page.goBack()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
  })
})
