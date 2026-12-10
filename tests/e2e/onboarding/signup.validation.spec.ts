import { test } from '../support/fixtures'
import { button, existingAccount, expect, fillSignUp, heading, newPerson } from '../support/onboarding'

// The form under test is filled in by hand; accounts it needs beforehand are created behind it.
test.describe.configure({ timeout: 120_000 })

test.describe('switching between sign in and sign up', () => {
  test('moves focus to the first field @a11y', async ({ page }) => {
    await page.goto('/login')
    await button(page, 'Create an account').click()
    await expect(page.getByLabel('Your name')).toBeFocused()
    await button(page, 'Sign in').click()
    await expect(page.getByLabel('Email address')).toBeFocused()
  })
})

test.describe('sign-up validation', () => {
  test('asks for a name and sends nothing without one @regression', async ({ page }) => {
    const requests: string[] = []
    page.on('request', (request) => { if (request.url().includes('/auth/sign-up')) requests.push(request.url()) })
    await page.goto('/login')
    await button(page, 'Create an account').click()
    await page.getByLabel('Email address').fill(newPerson().email)
    await page.getByLabel('Password').fill('verify-password-123')
    await button(page, 'Create account').click()
    await expect(page.getByText('Enter your name.')).toBeVisible()
    await expect(page.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true')
    expect(requests).toEqual([])
  })

  test('shows an API validation error as text, not [object Object] @regression', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'The API produces this error')
    await page.goto('/login')
    await button(page, 'Create an account').click()
    // The API rejects reserved domains that the browser accepts.
    await fillSignUp(page, { ...newPerson(), email: 'someone@example.test' })
    await button(page, 'Create account').click()
    await expect(page.getByRole('alert')).toContainText('Email: value is not a valid email address')
    await expect(page.getByRole('alert')).not.toContainText('[object')
  })

  test('tells an existing account to sign in @regression', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'Mock sign-up accepts any email')
    const person = await existingAccount(page, mode)
    await button(page, 'Create an account').click()
    await fillSignUp(page, person)
    await button(page, 'Create account').click()
    await expect(page.getByRole('alert')).toHaveText('An account with this email already exists. Sign in instead.')
  })
})

test.describe('signing in', () => {
  test('sends a short password to the server and explains the rejection @regression', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'Mock sign-in has no stored password')
    const person = await existingAccount(page, mode)
    await page.getByLabel('Email address').fill(person.email)
    await page.getByLabel('Password').fill('short')
    await button(page, 'Sign in').click()
    await expect(page.getByRole('alert')).toHaveText('That email and password don’t match. Check them and try again.')
  })

  test('a returning user with a workspace still gets the picker @regression', async ({ page, mode }) => {
    const person = await existingAccount(page, mode, { workspace: 'Acme Security' })
    await page.getByLabel('Email address').fill(person.email)
    await page.getByLabel('Password').fill(person.password)
    await button(page, 'Sign in').click()
    await expect(heading(page, 'Choose a workspace')).toBeVisible()
  })
})
