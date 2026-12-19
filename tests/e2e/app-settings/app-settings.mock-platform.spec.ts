import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { connectDialog } from '../support/github'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Covers the backend-free local mock; no platform API is intercepted.')

test.describe('GitHub in the backend-free mock', () => {
  test('a local platform owner can set up the GitHub App, and the workspace Integrations page shares it @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    await connectDialog(page).getByRole('radio', { name: /An organization/ }).check()
    await connectDialog(page).getByLabel('Organization name').fill('acme-labs')
    await connectDialog(page).getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect(connectDialog(page)).toHaveCount(0)
    await expect(dialog.getByText('Zentra (acme-labs)').first()).toBeVisible()

    await page.goto(`/${workspaceId}/workspace-management?section=integrations`)
    const github = page.getByRole('region', { name: 'GitHub', exact: true })
    await expect(github.getByText('Setup not finished', { exact: true })).toBeVisible()
    await expect(github.getByText('acme-labs', { exact: true })).toBeVisible()
  })

  test('the old workspace GitHub link reaches Integrations for an owner who is not the platform owner @regression', async ({ page }) => {
    await seedPlatform(page, { owner: false })
    const { workspaceId } = await openMockWorkspace(page, { path: '/app-settings', shell: false })
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=integrations$`))
    await expect(page.getByRole('region', { name: 'GitHub', exact: true })).toBeVisible()

    await page.goto(`/${workspaceId}/app-settings?section=about`)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=about$`))
  })
})
