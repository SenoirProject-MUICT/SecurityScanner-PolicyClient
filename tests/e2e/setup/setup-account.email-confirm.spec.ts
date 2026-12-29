import { expect, test } from '../support/fixtures'
import { createOwner, enterSetupCode, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

test('email confirmation: sign in afterwards in the same tab and finish setup @regression', async ({ page }) => {
  await openSetup(page, { confirmEmail: true })
  await enterSetupCode(page)
  await createOwner(page, { email: 'new@example.com' })

  await expect(page.getByRole('tab', { name: 'Sign in' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByLabel('Email address')).toHaveValue('new@example.com')
  await expect(page.getByText('Your account is ready. Check your email to confirm it, then sign in here to finish setup.')).toBeVisible()

  await page.getByLabel('Password', { exact: true }).fill('long-enough-1')
  await page.getByRole('button', { name: 'Sign in and continue' }).click()

  await expect(heading(page, 'Who can register?')).toBeVisible()
})
