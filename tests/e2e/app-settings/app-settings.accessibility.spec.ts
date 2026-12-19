import { expect, test } from '../support/fixtures'
import { connectDialog, connectGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'App settings are drawn by the mock client.')

test.describe('Installation settings accessibility', () => {
  test('has a labelled Settings dialog, section heading and decorative status dots @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })

    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(settings).toBeVisible()
    await expect(settings.getByRole('heading', { level: 2, name: 'GitHub connection', exact: true })).toBeVisible()
    await expect(settings.getByRole('region', { name: 'This workspace', exact: true })).toBeVisible()
    await connectGithubApp(page)
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()

    const dot = settings.locator('.app-settings-status i').first()
    await expect(dot).toHaveAttribute('aria-hidden', 'true')
  })

  test('announces the external GitHub settings link @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await connectGithubApp(page)
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()

    const link = page.getByRole('link', { name: 'Manage on GitHub, opens in a new tab', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  test('puts the failed return in a role alert inside a labelled dialog @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github&github_app=error&reason=cancelled', shell: false })
    const dialog = connectDialog(page)
    await expect(dialog).toHaveAccessibleName('GitHub didn’t finish')
    await expect(dialog).toHaveAccessibleDescription('Nothing was saved, so you can try again.')
    await expect(dialog.getByRole('alert')).toContainText('You cancelled on GitHub.')

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'This workspace', level: 3 })).toBeFocused()
  })
})
