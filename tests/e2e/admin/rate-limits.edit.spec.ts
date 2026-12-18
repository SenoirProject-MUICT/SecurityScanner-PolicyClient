import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Rate limits are tested against mocked platform endpoints.')

test.describe('Administration: Rate limits edit, conflict, and reset', () => {
  test('validates bounds, saves changed fields with version, and announces success @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Default 10 · 3 to 50').first()).toBeVisible()

    const addressInput = dialog.getByLabel('Failed sign-ins per network address')
    await addressInput.fill('400')
    await expect(addressInput).toHaveAttribute('aria-invalid', 'true')
    await expect(dialog.getByText('Enter a whole number from 10 to 300.')).toBeVisible()

    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(addressInput).toBeFocused()
    expect(calls.rateLimitPuts).toHaveLength(0)

    await addressInput.fill('30')
    const emailInput = dialog.getByLabel('Failed sign-ins per email')
    await emailInput.fill('8')
    await expect(dialog.getByText('1 unsaved change')).toBeVisible()

    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect.poll(() => calls.rateLimitPuts).toEqual([
      { values: { signInFailuresPerEmail: 8 }, version: 3 },
    ])
    await expect(dialog.getByText('Saved. New limits apply now.')).toBeVisible()
  })

  test('409 conflict keeps edits and offers Reload limits @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      putRateLimits: () => ({ status: 409, body: { detail: 'The setting changed or a transfer is already pending.' } }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByLabel('Failed sign-ins per email').fill('8')
    await dialog.getByRole('button', { name: 'Save changes' }).click()

    await expect(dialog.getByText('These limits changed in another session.')).toBeVisible()
    await expect(dialog.getByLabel('Failed sign-ins per email')).toHaveValue('8')
    await dialog.getByRole('button', { name: 'Reload limits' }).click()
    await expect(dialog.getByLabel('Failed sign-ins per email')).toHaveValue('10')
  })

  test('Reset to defaults opens alertdialog and sends DELETE /platform/rate-limits @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, {
      rateLimits: {
        values: { signInFailuresPerEmail: 8, signInFailuresPerAddress: 30, passwordChangeFailuresPerUser: 10, windowMinutes: 15 },
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Reset to defaults…' }).click()

    const alert = page.getByRole('alertdialog', { name: 'Reset all limits to their defaults?' })
    await expect(alert).toBeVisible()
    await expect(alert.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expect(alert).toContainText('Failed sign-ins per email goes back to 10.')

    await alert.getByRole('button', { name: 'Reset limits' }).click()
    await expect.poll(() => calls.rateLimitResets).toBe(1)
    await expect(dialog.getByLabel('Failed sign-ins per email')).toHaveValue('10')
  })
})
