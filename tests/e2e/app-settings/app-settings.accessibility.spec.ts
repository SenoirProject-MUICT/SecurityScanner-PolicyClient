import { expect, test } from '../support/fixtures'
import { connectDialog, connectWorkspaceGithub, seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'App settings are drawn by the mock client.')

test.describe('Installation settings accessibility', () => {
  test('has a labelled Integrations heading, GitHub region and decorative status dots @a11y', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })

    await expect(page.getByRole('heading', { level: 1, name: 'Integrations', exact: true })).toBeVisible()
    const region = page.getByRole('region', { name: 'GitHub', exact: true })
    await expect(region).toBeVisible()
    await connectWorkspaceGithub(page)

    const dot = region.locator('.app-settings-status i').first()
    await expect(dot).toHaveAttribute('aria-hidden', 'true')
  })

  test('announces the external GitHub settings link @a11y', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    await connectWorkspaceGithub(page)

    const link = page.getByRole('link', { name: 'Manage acme-labs on GitHub, opens in a new tab', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  test('puts the failed return in a role alert inside a labelled dialog and restores focus @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations&github_app=error&reason=cancelled', shell: false })
    const dialog = connectDialog(page)
    await expect(dialog).toHaveAccessibleName('GitHub didn’t finish')
    await expect(dialog).toHaveAccessibleDescription('Nothing was saved, so you can try again.')
    await expect(dialog.getByRole('alert')).toContainText('You cancelled on GitHub.')
    await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(0)

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'GitHub', level: 2 })).toBeFocused()
  })
})
