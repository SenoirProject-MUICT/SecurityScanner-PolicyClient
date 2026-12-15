import { expect, test } from '../support/fixtures'
import { connectDialog, connectGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'App settings are drawn by the mock client.')

test.describe('App settings accessibility', () => {
  test('has one H1, labelled sections and decorative status dots @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings' })

    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1, name: 'App settings', exact: true })).toBeVisible()
    for (const name of ['GitHub', 'Server', 'About']) await expect(page.getByRole('region', { name })).toBeVisible()
    await expect(page.locator('section[aria-labelledby]')).toHaveCount(3)

    const dot = page.locator('.app-settings-status i').first()
    await expect(dot).toHaveAttribute('aria-hidden', 'true')
  })

  test('announces the external GitHub settings link @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings' })
    await connectGithubApp(page)
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()

    const link = page.getByRole('link', { name: 'Manage on GitHub, opens in a new tab', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  test('puts the failed return in a role alert inside a labelled dialog @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings?github_app=error&reason=cancelled', shell: false })
    const dialog = connectDialog(page)
    await expect(dialog).toHaveAccessibleName('GitHub didn’t finish')
    await expect(dialog).toHaveAccessibleDescription('Nothing was saved, so you can try again.')
    await expect(dialog.getByRole('alert')).toContainText('You cancelled on GitHub.')

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'GitHub', level: 2 })).toBeFocused()
  })
})
