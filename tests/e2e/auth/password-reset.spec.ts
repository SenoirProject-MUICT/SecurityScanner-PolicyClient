import { expect, test } from '../support/fixtures'

const VALID_HEX_TOKEN = 'a'.repeat(64)

test.describe('forgotten password and reset link', () => {
  test('opens forgot password from sign-in carrying the typed email and gives the same answer for every address @smoke @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.goto('/login')
    await page.getByLabel('Email address').fill('sam@example.com')
    await page.getByRole('button', { name: 'Forgot password?' }).click()

    await expect(page).toHaveURL(/\/forgot-password$/)
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
    await expect(page.getByLabel('Email address')).toHaveValue('sam@example.com')

    await page.getByRole('button', { name: 'Send reset link' }).click()
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
    await expect(page.getByText('If we can send a reset link to sam@example.com, it will arrive by email. It works once, for 1 hour. Nothing there? Look in the spam folder, or ask your platform owner for a link.')).toBeVisible()
    await expect(page.getByRole('button', { name: /Send again in 0:\d{2}/ })).toBeDisabled()

    // Unknown address gets the exact same answer wording.
    await page.getByRole('button', { name: 'Back to sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await page.getByLabel('Email address').fill('nobody@unknown.example')
    await page.getByRole('button', { name: 'Forgot password?' }).click()
    await page.getByRole('button', { name: 'Send reset link' }).click()
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
    await expect(page.getByText('If we can send a reset link to nobody@unknown.example, it will arrive by email. It works once, for 1 hour. Nothing there? Look in the spam folder, or ask your platform owner for a link.')).toBeVisible()
  })

  test('counts down 60 seconds before allowing resend @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock clock and auth service')
    await page.clock.install()
    await page.goto('/forgot-password')
    await page.getByLabel('Email address').fill('sam@example.com')
    await page.getByRole('button', { name: 'Send reset link' }).click()

    await expect(page.getByRole('button', { name: 'Send again in 1:00' })).toBeDisabled()
    await page.clock.fastForward(12_000)
    await expect(page.getByRole('button', { name: 'Send again in 0:48' })).toBeDisabled()
    await page.clock.fastForward(49_000)
    const resend = page.getByRole('button', { name: 'Send again' })
    await expect(resend).toBeEnabled()
    await resend.click()
    await expect(page.getByRole('button', { name: /Send again in (1:00|0:59)/ })).toBeDisabled()
  })

  test('uses auth capabilities to show no-email screen and falls back to the form on error @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth capabilities')
    await page.goto('/login')
    await page.evaluate(() => {
      localStorage.setItem('zentra.mock.auth.capabilities', JSON.stringify({
        registration: 'open',
        registrationPolicyAvailable: true,
        emailLinkState: 'off',
        passwordRecovery: 'contactPlatformOwner',
      }))
      localStorage.removeItem('zentra.mock.auth.capabilities.error')
    })

    await page.goto('/forgot-password')
    await expect(page.getByRole('heading', { name: 'You can’t reset your password by email' })).toBeVisible()
    await expect(page.getByText('Ask your platform owner for a one-time reset link.')).toBeVisible()
    await expect(page.getByLabel('Email address')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Back to sign in' })).toBeVisible()

    // Dead link omits "Get a new link" when passwordRecovery is contactPlatformOwner.
    await page.goto('/reset-password')
    await expect(page.getByRole('heading', { name: 'This reset link doesn’t work any more' })).toBeVisible()
    await expect(page.getByText('Ask your platform owner for a new link.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Get a new link' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Back to sign in' })).toBeVisible()

    // https_required also maps to contactPlatformOwner.
    await page.evaluate(() => {
      localStorage.setItem('zentra.mock.auth.capabilities', JSON.stringify({
        registration: 'open',
        registrationPolicyAvailable: true,
        emailLinkState: 'https_required',
        passwordRecovery: 'contactPlatformOwner',
      }))
    })
    await page.goto('/forgot-password')
    await expect(page.getByRole('heading', { name: 'You can’t reset your password by email' })).toBeVisible()

    // If GET /auth/capabilities fails, keep the normal form usable instead of showing a false "no email".
    await page.evaluate(() => {
      localStorage.removeItem('zentra.mock.auth.capabilities')
      localStorage.setItem('zentra.mock.auth.capabilities.error', '1')
    })
    await page.goto('/forgot-password')
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
    await expect(page.getByLabel('Email address')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send reset link' })).toBeVisible()
  })

  test('strips the fragment token, stores nothing on disk, makes no external requests, validates errors, and signs out after reset @smoke @a11y', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    const externalRequests: string[] = []
    page.on('request', (request) => {
      const url = request.url()
      if (/^https?:\/\//.test(url) && !url.startsWith('http://localhost') && !url.startsWith('http://127.0.0.1')) {
        externalRequests.push(url)
      }
    })

    // Seed an existing session so we prove reset signs out this browser too.
    await page.goto('/login')
    await page.evaluate(() => {
      localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify({ id: 'mock-sam', name: 'Sam Rivera', email: 'sam@example.com' }))
      localStorage.setItem('zentra.mock.devices', JSON.stringify([
        { id: 'd1', deviceLabel: 'Chrome on macOS', createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(), isCurrent: true },
        { id: 'd2', deviceLabel: 'Safari on iPhone', createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(), isCurrent: false },
      ]))
      sessionStorage.clear()
    })

    await page.goto(`/reset-password#token=${VALID_HEX_TOKEN}`)
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
    await expect(page.getByText('Saving it signs you out on every device, also this one.')).toBeVisible()
    await expect(page).toHaveURL(/\/reset-password$/)

    const leaked = await page.evaluate((token) => {
      const inLocal = Object.values(localStorage).some((v) => v.includes(token))
      const inSession = Object.values(sessionStorage).some((v) => v.includes(token))
      return inLocal || inSession
    }, VALID_HEX_TOKEN)
    expect(leaked).toBe(false)
    expect(externalRequests).toEqual([])

    // Validation errors focus the first invalid field.
    await page.getByLabel('New password', { exact: true }).fill('1234')
    await page.getByLabel('New password again').fill('1234567')
    await page.getByRole('button', { name: 'Save new password' }).click()
    await expect(page.getByText('Use at least 8 characters.')).toBeVisible()
    await expect(page.getByText('The two passwords don’t match.')).toBeVisible()
    await expect(page.getByLabel('New password', { exact: true })).toBeFocused()

    // Successful save clears the local session and shows screen 6.9.
    await page.getByLabel('New password', { exact: true }).fill('StrongPass123!')
    await page.getByLabel('New password again').fill('StrongPass123!')
    await page.getByRole('button', { name: 'Save new password' }).click()
    await expect(page.getByRole('heading', { name: 'Your password is changed' })).toBeVisible()
    await expect(page.getByText('You’re signed out everywhere. Sign in with your new password.')).toBeVisible()
    const stillSignedIn = await page.evaluate(() => localStorage.getItem('policy-desk.mock-auth.v1'))
    expect(stillSignedIn).toBeNull()

    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('shows dead link for missing or refused token @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.goto('/reset-password')
    await expect(page.getByRole('heading', { name: 'This reset link doesn’t work any more' })).toBeVisible()
    await expect(page.getByText('Each link works once and only for a short time. Your password hasn’t changed.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Get a new link' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Back to sign in' })).toBeVisible()
  })

  test('handles password_rejected, temporarily_unavailable, recovery_in_progress, and reset_outcome_unknown without auto-retry @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service error flags')
    const cases = [
      { flag: 'password_rejected', heading: 'Choose a different password', body: /Ask for a new link/i, action: 'Get a new link' },
      { flag: 'temporarily_unavailable', heading: 'Couldn’t save your new password', body: /Try again later with a new link/i, action: 'Get a new link' },
      { flag: 'reset_outcome_unknown', heading: 'Couldn’t check your new password', body: 'We couldn’t check if your new password was saved. Try to sign in with it. If that doesn’t work, ask for a new link.', action: 'Sign in' },
    ]
    for (const item of cases) {
      await page.goto('/login')
      await page.evaluate((flag) => localStorage.setItem('zentra.mock.passwordReset.error', flag), item.flag)
      await page.goto(`/reset-password#token=${VALID_HEX_TOKEN}`)
      await page.getByLabel('New password', { exact: true }).fill('StrongPass123!')
      await page.getByLabel('New password again').fill('StrongPass123!')
      await page.getByRole('button', { name: 'Save new password' }).click()
      await expect(page.getByRole('heading', { name: item.heading })).toBeVisible()
      await expect(page.getByText(item.body)).toBeVisible()
      await expect(page.getByRole('button', { name: item.action })).toBeVisible()
    }

    // recovery_in_progress keeps the form so the link is not used up.
    await page.goto('/login')
    await page.evaluate(() => localStorage.setItem('zentra.mock.passwordReset.error', 'recovery_in_progress'))
    await page.goto(`/reset-password#token=${VALID_HEX_TOKEN}`)
    await page.getByLabel('New password', { exact: true }).fill('StrongPass123!')
    await page.getByLabel('New password again').fill('StrongPass123!')
    await page.getByRole('button', { name: 'Save new password' }).click()
    await expect(page.getByRole('alert')).toContainText('already being changed')
    await expect(page.getByRole('button', { name: 'Save new password' })).toBeVisible()

    // Generic 503 (not code=temporarily_unavailable) keeps the link usable.
    await page.goto('/login')
    await page.evaluate(() => localStorage.setItem('zentra.mock.passwordReset.error', 'generic_503'))
    await page.goto(`/reset-password#token=${VALID_HEX_TOKEN}`)
    await page.getByLabel('New password', { exact: true }).fill('StrongPass123!')
    await page.getByLabel('New password again').fill('StrongPass123!')
    await page.getByRole('button', { name: 'Save new password' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save new password' })).toBeVisible()
  })

  test('fits phone 390px viewport with 44px tap targets @mobile @a11y', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/forgot-password')
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
    const sendBtn = await page.getByRole('button', { name: 'Send reset link' }).boundingBox()
    expect(sendBtn?.height ?? 0).toBeGreaterThanOrEqual(44)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    expect(overflow).toBe(true)

    await page.goto(`/reset-password#token=${VALID_HEX_TOKEN}`)
    const saveBtn = await page.getByRole('button', { name: 'Save new password' }).boundingBox()
    expect(saveBtn?.height ?? 0).toBeGreaterThanOrEqual(44)
    const resetOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    expect(resetOverflow).toBe(true)
  })
})
