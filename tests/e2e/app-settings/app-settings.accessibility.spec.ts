import { expect, test } from '../support/fixtures'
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
    await page.getByRole('region', { name: 'GitHub' }).getByRole('button', { name: 'Connect GitHub', exact: true }).click()

    const link = page.getByRole('link', { name: 'Manage on GitHub, opens in a new tab', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  test('shows a role alert on a failed return and dismisses it from the keyboard @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings?github=error&reason=cancelled' })
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('Could not connect GitHub')
    await expect(alert).toContainText('You cancelled on GitHub, so nothing was connected.')

    const dismiss = alert.getByRole('button', { name: 'Dismiss', exact: true })
    await dismiss.focus()
    await page.keyboard.press('Enter')
    await expect(alert).toHaveCount(0)
  })
})
