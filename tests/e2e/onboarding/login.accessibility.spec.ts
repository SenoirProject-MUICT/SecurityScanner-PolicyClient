import { expect, test } from '../support/fixtures'
import { button } from '../support/onboarding'

test.describe('sign-in form accessibility', () => {
  test('names each field without an error and describes nothing @a11y', async ({ page }) => {
    await page.goto('/login')
    const email = page.getByLabel('Email address')
    const password = page.getByLabel('Password')

    await expect(email).toHaveAccessibleName('Email address')
    await expect(password).toHaveAccessibleName('Password')
    await expect(email).toHaveAccessibleDescription('')
    await expect(password).toHaveAccessibleDescription('')
    await expect(email).not.toHaveAttribute('aria-describedby', /./)
    await expect(password).not.toHaveAttribute('aria-describedby', /./)
  })

  test('describes an error without changing the name, and announces it @a11y', async ({ page }) => {
    await page.goto('/login')
    const email = page.getByLabel('Email address')
    const password = page.getByLabel('Password')
    await button(page, 'Sign in').click()

    await expect(email).toHaveAccessibleName('Email address')
    await expect(password).toHaveAccessibleName('Password')
    await expect(email).toHaveAccessibleDescription('Enter a valid email address.')
    await expect(password).toHaveAccessibleDescription('Enter your password.')
    await expect(email).toHaveAttribute('aria-describedby', 'login-email-error')
    await expect(password).toHaveAttribute('aria-describedby', 'login-password-error')
    await expect(page.getByRole('alert')).toHaveCount(2)
    await expect(page.locator('#login-email-error')).toHaveRole('alert')
    await expect(page.locator('#login-password-error')).toHaveRole('alert')
  })

  test('keeps the name and password names while their errors show @a11y', async ({ page }) => {
    await page.goto('/login')
    await button(page, 'Create an account').click()
    await button(page, 'Create account').click()

    const name = page.getByLabel('Your name')
    const email = page.getByLabel('Email address')
    const password = page.getByLabel('Password')
    await expect(name).toHaveAccessibleName('Your name')
    await expect(email).toHaveAccessibleName('Email address')
    await expect(password).toHaveAccessibleName('Password')
    await expect(name).toHaveAccessibleDescription('Enter your name.')
    await expect(password).toHaveAccessibleDescription('Use at least 8 characters.')
    await expect(name).toHaveAttribute('aria-describedby', 'login-name-error')
    await expect(page.locator('#login-name-error')).toHaveRole('alert')
  })
})

test.describe('the sign-in story heading', () => {
  test('reads the rolling words once, as part of the heading @a11y', async ({ page }) => {
    await page.goto('/login')
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toHaveAccessibleName('Clear policies. Confident decisions.')
  })
})

test.describe('a sign-in that never reaches the server', () => {
  test('names Zentra instead of the transport error @a11y', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'The mock client never sends the sign-in request.')
    await page.route('**/auth/sign-in', (route) => route.abort('failed'))
    await page.goto('/login')
    await page.getByLabel('Email address').fill('e2e-person@example.com')
    await page.getByLabel('Password').fill('verify-password-123')
    await button(page, 'Sign in').click()

    const alert = page.getByRole('alert')
    await expect(alert).toHaveText('Could not reach Zentra. Check your connection and try again.')
    await expect(alert).not.toContainText('Network Error')
  })
})
