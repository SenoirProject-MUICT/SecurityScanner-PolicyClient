import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

const VALID_HEX_TOKEN = 'c'.repeat(64)

test.describe('confirm email address', () => {
  test('shows Not confirmed yet, sends confirmation email with 60s cooldown, and hides button when Confirmed @smoke @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.clock.install()
    await page.addInitScript(() => {
      if (localStorage.getItem('zentra.mock.auth.emailVerified') === null) {
        localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      }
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
    const dialog = settingsDialog(page)

    await expect(dialog.getByText('Confirm it so you can reset your password.')).toBeVisible()
    await expect(dialog.getByText('Not confirmed yet')).toBeVisible()
    await dialog.getByRole('button', { name: 'Send confirmation email' }).click()

    await expect(dialog.getByText('We sent you a link. It works once, for 30 minutes. Check the spam folder too.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Send again in 1:00' })).toBeDisabled()
    await page.clock.fastForward(8_000)
    await expect(dialog.getByRole('button', { name: 'Send again in 0:52' })).toBeDisabled()
    await page.clock.fastForward(53_000)
    await expect(dialog.getByRole('button', { name: 'Send again' })).toBeEnabled()

    // Once confirmed, no button is shown.
    await page.evaluate(() => localStorage.setItem('zentra.mock.auth.emailVerified', '1'))
    await page.reload()
    await expect(settingsDialog(page).getByText('Confirmed', { exact: true })).toBeVisible()
    await expect(settingsDialog(page).getByRole('button', { name: /Send confirmation|Send again/ })).toHaveCount(0)
  })

  test('redirects signed-out visitor to sign in, keeps token in memory only, confirms only on click, and handles dead links @smoke @a11y', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.goto('/login')
    await page.evaluate(() => {
      localStorage.removeItem('policy-desk.mock-auth.v1')
      localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      localStorage.setItem('zentra.mock.platform.email', JSON.stringify({
        activeServiceId: 'svc-1',
        generation: 1,
        emailLinkState: 'available',
        lastSentAt: null,
        failing: null,
        services: [{ id: 'svc-1', provider: 'brevo', label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, tlsMode: 'starttls', region: null, fromEmail: 'noreply@zentra.example', fromName: 'Zentra', hasSecret: true, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
      }))
      sessionStorage.clear()
    })

    await page.goto(`/confirm-email#token=${VALID_HEX_TOKEN}`)
    await expect(page).toHaveURL(/\/login$/)

    const leaked = await page.evaluate((token) => (
      Object.values(localStorage).some((v) => v.includes(token))
      || Object.values(sessionStorage).some((v) => v.includes(token))
    ), VALID_HEX_TOKEN)
    expect(leaked).toBe(false)

    // Sign in to return to /confirm-email with the token kept in memory.
    await page.getByLabel('Email address').fill('sam@example.com')
    await page.getByLabel('Password').fill('password123')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/confirm-email$/)
    await expect(page.getByRole('heading', { name: 'Confirm your email address?' })).toBeVisible()
    await expect(page.getByText('You’re signed in as sam@example.com. Confirming shows that this address is yours.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirm address' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Not now' })).toBeVisible()

    // Confirming happens only after clicking the button.
    const verifiedBefore = await page.evaluate(() => localStorage.getItem('zentra.mock.auth.emailVerified'))
    expect(verifiedBefore).toBe('0')

    await page.getByRole('button', { name: 'Confirm address' }).click()
    await expect(page.getByRole('heading', { name: 'Your email address is confirmed' })).toBeVisible()
    await expect(page.getByText('If you forget your password, you can now get a reset link at sam@example.com.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toBeVisible()

    // Dead or wrong-account link shows screen 7.5.
    await page.goto('/confirm-email#token=' + 'dead'.padEnd(64, '0'))
    await expect(page.getByRole('heading', { name: 'Confirm your email address?' })).toBeVisible()
    await page.getByRole('button', { name: 'Confirm address' }).click()
    await expect(page.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible()
    await expect(page.getByText('It works once, for 30 minutes, and only for the account that asked for it. You can send a new one in Settings, under Account.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open account settings' })).toBeVisible()
  })

  test('shows email-off message when email is turned off before confirming @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.goto('/login')
    await page.evaluate(() => {
      localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify({ id: 'mock-sam', name: 'Sam Rivera', email: 'sam@example.com' }))
      localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      localStorage.setItem('zentra.mock.emailConfirm.error', 'email_unavailable')
    })
    await page.goto(`/confirm-email#token=${VALID_HEX_TOKEN}`)
    await page.getByRole('button', { name: 'Confirm address' }).click()
    await expect(page.getByText('Email isn’t connected right now, so this can’t be confirmed.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open account settings' })).toBeVisible()
  })

  test('shows Can’t use row on Account settings when email is off for the platform owner @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock platform state')
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      localStorage.setItem('zentra.mock.setup.owner', 'mock-e2e-admin')
      localStorage.setItem('zentra.mock.platform.email', JSON.stringify({
        activeServiceId: null,
        generation: 1,
        emailLinkState: 'off',
        lastSentAt: null,
        failing: null,
        services: [],
      }))
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Confirmation emails')).toBeVisible()
    await expect(dialog.getByText('Can’t use')).toBeVisible()
    await expect(dialog.getByText('Email isn’t connected. Connect a service to send emails.')).toBeAttached()
    await expect(dialog.getByRole('button', { name: 'Connect email' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Send confirmation email' })).toHaveCount(0)
  })

  test('shows Can’t use row without clicking for non-owners from capabilities @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth capabilities')
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      localStorage.setItem('zentra.mock.auth.capabilities', JSON.stringify({
        registration: 'open',
        registrationPolicyAvailable: true,
        emailLinkState: 'off',
        passwordRecovery: 'contactPlatformOwner',
      }))
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Confirmation emails')).toBeVisible()
    await expect(dialog.getByText('Can’t use')).toBeVisible()
    await expect(dialog.getByText('Email isn’t connected. Ask your platform owner to connect email. You can still sign in.')).toBeAttached()
    await expect(dialog.getByRole('button', { name: 'Connect email' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Send confirmation email' })).toHaveCount(0)
  })

  test('keeps confirmation button usable when capabilities fails and still handles 409 email_unavailable @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth capabilities error')
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      localStorage.setItem('zentra.mock.auth.capabilities.error', '1')
      localStorage.setItem('zentra.mock.emailConfirm.error', 'email_unavailable')
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const dialog = settingsDialog(page)
    const sendBtn = dialog.getByRole('button', { name: 'Send confirmation email' })
    await expect(sendBtn).toBeVisible()
    await sendBtn.click()
    await expect(dialog.getByText('Confirmation emails')).toBeVisible()
    await expect(dialog.getByText('Can’t use')).toBeVisible()
  })

  test('shows neither Not confirmed yet nor a button when emailVerified is unknown, and ignores refresh failure or cross-tab sign-out after confirm @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.addInitScript(() => {
      if (localStorage.getItem('zentra.mock.auth.emailVerified') === null) {
        localStorage.setItem('zentra.mock.auth.emailVerified', 'unknown')
      }
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('alex@example.com', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Not confirmed yet')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: /Send confirmation|Send again/ })).toHaveCount(0)

    // Cross-tab sign-out while confirming must not restore the old user, yet confirmation succeeds.
    await page.evaluate(() => {
      localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      localStorage.setItem('zentra.mock.emailConfirm.signOutDuringComplete', '1')
    })
    await page.goto(`/confirm-email#token=${VALID_HEX_TOKEN}`)
    await expect(page.getByRole('heading', { name: 'Confirm your email address?' })).toBeVisible()
    await expect(page.evaluate(() => window.location.hash)).resolves.toBe('')
    await page.getByRole('button', { name: 'Confirm address' }).click()
    await expect(page.getByRole('heading', { name: 'Your email address is confirmed' })).toBeVisible()
    await expect(page.evaluate(() => localStorage.getItem('policy-desk.mock-auth.v1'))).resolves.toBeNull()
  })

  test('marks the matching signed-in user Confirmed even when the post-confirm refresh fails @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses mock auth service')
    await page.addInitScript(() => {
      if (localStorage.getItem('zentra.mock.auth.emailVerified') === null) {
        localStorage.setItem('zentra.mock.auth.emailVerified', '0')
      }
      localStorage.setItem('zentra.mock.platform.email', JSON.stringify({
        activeServiceId: 'svc-1',
        generation: 1,
        emailLinkState: 'available',
        lastSentAt: null,
        failing: null,
        services: [{ id: 'svc-1', provider: 'brevo', label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, tlsMode: 'starttls', region: null, fromEmail: 'noreply@zentra.example', fromName: 'Zentra', hasSecret: true, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
      }))
      localStorage.setItem('zentra.mock.emailConfirm.refreshError', '1')
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(settingsDialog(page).getByText('Not confirmed yet')).toBeVisible()

    // Navigate via SPA route so auth-store stays in memory (no reload).
    await page.evaluate((token) => {
      window.history.pushState({}, '', `/confirm-email#token=${token}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, VALID_HEX_TOKEN)
    await expect(page.getByRole('heading', { name: 'Confirm your email address?' })).toBeVisible()
    await page.getByRole('button', { name: 'Confirm address' }).click()
    await expect(page.getByRole('heading', { name: 'Your email address is confirmed' })).toBeVisible()

    await page.getByRole('button', { name: 'Open Zentra' }).click()
    await page.evaluate(() => {
      const url = new URL(window.location.href)
      url.searchParams.set('settings', 'account')
      window.history.pushState({}, '', `${url.pathname}${url.search}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(settingsDialog(page).getByText('Confirmed', { exact: true })).toBeVisible()
    await expect(settingsDialog(page).getByRole('button', { name: /Send confirmation|Send again/ })).toHaveCount(0)
  })
})
