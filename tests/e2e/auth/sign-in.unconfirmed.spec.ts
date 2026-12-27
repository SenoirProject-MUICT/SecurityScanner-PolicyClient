import { expect, test, uniqueId } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The unconfirmed-address answer is reproduced by the mock auth service.')

test.describe('sign-in with an unconfirmed address', () => {
  test('tells the person to confirm the email address first @regression', async ({ page }) => {
    await page.goto('/login')

    // The mock answers any address starting with "unconfirmed" the way the API does for an
    // address that has not been confirmed yet, even when the password is right.
    await page.getByLabel('Email address').fill(`unconfirmed-${uniqueId()}@example.com`)
    await page.getByLabel('Password').fill('valid-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()

    await expect(page.getByRole('alert')).toHaveText('Confirm your email address first, then sign in.')
    await expect(page).toHaveURL(/\/login$/)
  })
})
