import { expect, test, uniqueId } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The 429 is reproduced by the mock auth service.')

const signIn = (page: import('@playwright/test').Page) =>
  page.getByRole('button', { name: 'Sign in', exact: true })

test.describe('sign-in rate limiting', () => {
  test('shows the too-many-attempts message with the wait from Retry-After @regression', async ({ page }) => {
    await page.goto('/login')
    const email = page.getByLabel('Email address')
    const password = page.getByLabel('Password')
    const alert = page.locator('.login-alert')
    const blockedEmail = `rate-limited-${uniqueId()}@example.com`

    // The mock counts every failed attempt for one email; three short passwords reach its limit.
    for (let attempt = 0; attempt < 3; attempt++) {
      await email.fill(blockedEmail)
      await password.fill('short')
      await signIn(page).click()
      await expect(alert).toHaveText('Enter a valid email and a password with at least 6 characters.')
    }

    await signIn(page).click()

    await expect(alert).toHaveText('Too many sign-in attempts. Try again in 15 minutes.')
    await expect(page.getByRole('alert')).toHaveText('Too many sign-in attempts. Try again in 15 minutes.')

    // The counter is per email address: a different one is not blocked.
    await email.fill(`unaffected-${uniqueId()}@example.com`)
    await password.fill('valid-password')
    await signIn(page).click()
    await expect(page).not.toHaveURL(/\/login$/)
  })
})
