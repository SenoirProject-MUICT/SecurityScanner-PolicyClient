import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { openMockAccountWithStoredPassword, setMockDelay, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Password changes run against the mock auth.')

const trigger = (page: Page) => page.getByRole('button', { name: 'Change password' })
const current = (page: Page) => page.getByLabel('Current password', { exact: true })
const next = (page: Page) => page.getByLabel('New password', { exact: true })
const confirm = (page: Page) => page.getByLabel('Confirm new password', { exact: true })
const update = (page: Page) => page.getByRole('button', { name: 'Update password', exact: true })

async function openForm(page: Page) {
  await trigger(page).click()
  await expect(current(page)).toBeFocused()
}

test.describe('Account password', () => {
  test('shows errors under the fields for a short password, a mismatch and reusing the current password @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await openForm(page)

    await current(page).fill('old-password-1')
    await next(page).fill('short')
    await confirm(page).fill('short')
    await update(page).click()
    await expect(page.locator('#password-new-error')).toHaveText('Use at least 8 characters.')
    await expect(next(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(next(page)).toHaveAccessibleDescription(/Use at least 8 characters\./)

    await next(page).fill('new-password-1')
    await confirm(page).fill('different-1')
    await update(page).click()
    await expect(page.locator('#password-confirm-error')).toHaveText("Passwords don't match.")
    await expect(confirm(page)).toHaveAttribute('aria-invalid', 'true')

    await next(page).fill('old-password-1')
    await confirm(page).fill('old-password-1')
    await update(page).click()
    await expect(page.locator('#password-new-error')).toContainText("Choose a password you haven't used here.")
  })

  test('shows the server error when the current password is wrong and keeps the form open @regression', async ({ page }) => {
    await openMockAccountWithStoredPassword(page, 'old-password-1')
    await openForm(page)

    await current(page).fill('wrong-password-1')
    await next(page).fill('new-password-1')
    await confirm(page).fill('new-password-1')
    await update(page).click()

    const alert = page.getByRole('alert').filter({ hasText: 'Current password is wrong.' })
    await expect(alert).toContainText('Check it and try again. Nothing was changed.')
    await expect(current(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(current(page)).toHaveAccessibleDescription(/Current password is wrong\./)
    await expect(current(page)).toBeVisible()
  })

  test('updates the password, collapses the form, shows a toast and returns focus @smoke', async ({ page }) => {
    await openMockAccountWithStoredPassword(page, 'old-password-1')
    await openForm(page)

    await current(page).fill('old-password-1')
    await next(page).fill('new-password-1')
    await confirm(page).fill('new-password-1')
    await update(page).click()

    await expect(toast(page, 'Password updated')).toBeVisible()
    await expect(current(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()

    // The new password is now the one the mock checks.
    await openForm(page)
    await current(page).fill('old-password-1')
    await next(page).fill('another-password-1')
    await confirm(page).fill('another-password-1')
    await update(page).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Current password is wrong.' })).toBeVisible()
  })

  test('toggles password visibility and disables the fields while updating @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await openForm(page)

    await expect(current(page)).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Show current password' }).click()
    await expect(current(page)).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide current password' }).click()
    await expect(current(page)).toHaveAttribute('type', 'password')

    await setMockDelay(page, 'change-password', 600)
    await current(page).fill('old-password-1')
    await next(page).fill('new-password-1')
    await confirm(page).fill('new-password-1')
    await update(page).click()

    await expect(page.getByRole('button', { name: 'Updating…' })).toBeDisabled()
    await expect(current(page)).toBeDisabled()
    await expect(next(page)).toBeDisabled()
    await expect(confirm(page)).toBeDisabled()
    await expect(toast(page, 'Password updated')).toBeVisible()
  })

  test('collapses with Cancel or Escape and returns focus to Change password @a11y', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await openForm(page)

    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(current(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()

    await trigger(page).click()
    await expect(current(page)).toBeFocused()
    await current(page).fill('old-password-1')
    await page.keyboard.press('Escape')
    await expect(current(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
  })
})
