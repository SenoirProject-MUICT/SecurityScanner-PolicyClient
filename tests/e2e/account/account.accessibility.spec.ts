import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { pickInWindow, pictureWindow } from '../support/profile-picture'

test.skip(({ mode }) => mode !== 'mock', 'Account settings are drawn by the mock client.')

test.describe('Account settings accessibility', () => {
  test('has an H2 section title, labelled groups and an upload button described by the photo help @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })

    await expect(page.getByRole('tabpanel').getByRole('heading', { level: 2 })).toHaveCount(1)
    await expect(page.getByRole('tabpanel').getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
    for (const name of ['Profile', 'Sign-in', 'Where you’re signed in', 'Danger zone']) await expect(page.getByRole('region', { name })).toBeVisible()
    await expect(page.getByRole('tabpanel').locator('section[aria-labelledby]')).toHaveCount(4)

    const upload = page.getByRole('button', { name: 'Upload photo', exact: true })
    await expect(upload).toHaveAccessibleDescription('PNG, JPEG or WebP, up to 10 MB.')
    await expect(page.locator('input[type="file"]')).toHaveAttribute('accept', 'image/png,image/jpeg,image/webp')
  })

  test('follows the tab order and returns focus from the password form @a11y', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.platform.email', JSON.stringify({
        activeServiceId: 'svc-1',
        generation: 1,
        emailLinkState: 'available',
        lastSentAt: null,
        failing: null,
        services: [{ id: 'svc-1', provider: 'brevo', label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, tlsMode: 'starttls', region: null, fromEmail: 'noreply@zentra.example', fromName: 'Zentra', hasSecret: true, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
      }))
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const upload = page.getByRole('button', { name: 'Upload photo', exact: true })
    await upload.focus()

    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Name', { exact: true })).toBeFocused()

    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Send confirmation email' })).toBeFocused()

    await page.keyboard.press('Tab')
    const trigger = page.getByRole('button', { name: 'Change password' })
    await expect(trigger).toBeFocused()

    await page.keyboard.press('Enter')
    const current = page.getByLabel('Current password', { exact: true })
    await expect(current).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(current).toBeHidden()

    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused()
  })

  test('announces name and password errors and ties them to their fields @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const name = page.getByLabel('Name', { exact: true })
    await name.fill('')
    await expect(name).toHaveAttribute('aria-invalid', 'true')
    await expect(name).toHaveAccessibleDescription('Enter your name.')
    await expect(page.locator('#account-name-error')).toHaveRole('alert')

    await page.getByRole('button', { name: 'Change password' }).click()
    const current = page.getByLabel('Current password', { exact: true })
    await expect(current).toBeFocused()
    await current.fill('old-password-1')
    await page.getByLabel('New password', { exact: true }).fill('short')
    await page.getByLabel('Confirm new password', { exact: true }).fill('other')
    await page.getByRole('button', { name: 'Update password', exact: true }).click()

    const nextField = page.getByLabel('New password', { exact: true })
    const confirmField = page.getByLabel('Confirm new password', { exact: true })
    await expect(nextField).toHaveAccessibleDescription(/Use at least 8 characters\./)
    await expect(confirmField).toHaveAccessibleDescription("Passwords don't match.")
    await expect(nextField).toHaveAttribute('aria-invalid', 'true')
    await expect(confirmField).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByRole('alert').filter({ hasText: "Passwords don't match." })).toBeVisible()
  })

  test('announces why a picture was refused @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await pickInWindow(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') })

    await expect(pictureWindow(page).getByRole('alert')).toHaveText('“notes.txt” is not a picture Zentra can take. Choose a PNG, JPEG or WebP picture.')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Upload photo', exact: true })).toBeFocused()
  })
})
