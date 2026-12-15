import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockAccountWithStoredPassword } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'The 429 is reproduced by the mock auth service.')

const current = (page: Page) => page.getByLabel('Current password', { exact: true })
const next = (page: Page) => page.getByLabel('New password', { exact: true })
const confirm = (page: Page) => page.getByLabel('Confirm new password', { exact: true })
const update = (page: Page) => page.getByRole('button', { name: 'Update password', exact: true })

async function submitWrongCurrentPassword(page: Page) {
  await current(page).fill('wrong-password-1')
  await next(page).fill('new-password-1')
  await confirm(page).fill('new-password-1')
  await update(page).click()
}

test.describe('password-change rate limiting', () => {
  test('shows the too-many-attempts message under the current password field @regression', async ({ page }) => {
    await openMockAccountWithStoredPassword(page, 'old-password-1')
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(current(page)).toBeFocused()

    // The mock counts wrong current passwords per account; three reach its limit.
    for (let attempt = 0; attempt < 3; attempt++) {
      await submitWrongCurrentPassword(page)
      const wrong = page.getByRole('alert').filter({ hasText: 'Current password is wrong.' })
      await expect(wrong).toContainText('Check it and try again. Nothing was changed.')
    }

    await update(page).click()

    const alert = page.locator('#password-server-error')
    await expect(alert).toHaveText('Too many attempts. Try again in 15 minutes. Nothing was changed.')
    await expect(current(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(current(page)).toHaveAccessibleDescription(/Too many attempts\./)
    await expect(current(page)).toBeVisible()
  })
})
