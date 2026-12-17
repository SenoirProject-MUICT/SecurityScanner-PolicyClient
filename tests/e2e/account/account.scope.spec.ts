import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'Account settings are drawn by the mock client.')

test.describe('Account settings scope', () => {
  test('shows only the person’s own account and none of the application settings @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const content = page.locator('.settings-page')

    await expect(content.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
    await expect(content.getByText('Your profile and how you sign in. Changes here apply in every workspace.')).toBeVisible()
    for (const heading of ['Profile', 'Sign-in', 'Session']) await expect(content.getByRole('heading', { level: 2, name: heading, exact: true })).toBeVisible()

    for (const gone of ['Data connection', 'GitHub code review', 'GitHub', 'About', 'Version', 'YOUR ACCOUNT']) {
      await expect(content.getByText(gone, { exact: true })).toHaveCount(0)
    }
    await expect(content.getByText(/Signed in with/)).toHaveCount(0)
    await expect(content.getByText('Appearance', { exact: true })).toHaveCount(0)
  })

  test('shows the email as selectable text, not a disabled input @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const content = page.locator('.settings-page')

    const email = content.getByText('alex@example.com', { exact: true })
    await expect(email).toBeVisible()
    await expect(email).toHaveCSS('user-select', 'auto')
    await expect(content.locator('input[value="alex@example.com"], input[type="email"]')).toHaveCount(0)
    await expect(content.getByRole('textbox', { name: /email/i })).toHaveCount(0)
  })

  test('signs out from the Session section @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })

    const session = page.getByRole('region', { name: 'Session' })
    await expect(session.getByText('You are signed in on this device.')).toBeVisible()
    await session.getByRole('button', { name: 'Sign out', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  })
})
