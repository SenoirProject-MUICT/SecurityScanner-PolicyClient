import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Mock registration capabilities')

for (const policy of ['open', 'inviteOrCode', 'unreadable'] as const) {
  test(`create account follows the ${policy} registration policy @regression`, async ({ page }) => {
    await page.addInitScript((registration) => {
      localStorage.setItem('zentra.mock.auth.capabilities', JSON.stringify({
        registration: registration === 'unreadable' ? 'open' : registration,
        registrationPolicyAvailable: registration !== 'unreadable',
        emailLinkState: 'off',
      }))
    }, policy)
    await page.goto('/login?mode=create')

    if (policy === 'open') {
      await expect(page.getByLabel('Your name')).toBeVisible()
      await expect(page.getByLabel('Join code')).toHaveCount(0)
    } else {
      await expect(page.getByLabel('Join code')).toBeVisible()
      await page.getByRole('button', { name: 'I don’t have a link or a code' }).click()
      await expect(page.getByText(/The owner of a workspace can send you an invite link/)).toBeVisible()
    }
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  })
}

test('a capabilities request failure still requires a join code @regression', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zentra.mock.auth.capabilities.error', '1'))
  await page.goto('/login?mode=create')
  await expect(page.getByLabel('Join code')).toBeVisible()
})

test('replacing a registration link in the same tab scrubs and inspects the new token @regression', async ({ page }) => {
  const expiredToken = 'a'.repeat(64)
  const freshToken = 'b'.repeat(64)
  const inspected: string[] = []
  await page.route('**/auth/registration-email/inspect', async (route) => {
    const body = route.request().postDataJSON() as { token?: string } | null
    const token = body?.token ?? ''
    inspected.push(token)
    if (token === freshToken) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ admission: 'open' }) })
    } else {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Link expired.' }) })
    }
  })

  await page.goto(`/register#token=${expiredToken}`)
  await expect(page.getByRole('alert')).toHaveText(/This link doesn’t work/)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('')

  await page.evaluate((token) => { window.location.hash = `#token=${token}` }, freshToken)
  await expect(page.getByLabel('Your name')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('')
  expect(inspected).toEqual([expiredToken, freshToken])

  // Replacing a valid link with a malformed fragment clears the previous proof and scrubs the URL.
  await page.evaluate(() => { window.location.hash = '#token=not-valid' })
  await expect(page.getByRole('alert')).toHaveText(/This link doesn’t work/)
  await expect(page.getByLabel('Your name')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('')
})

test('mock registration stays usable when a mock email provider is connected @regression', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('zentra.mock.platform.email', JSON.stringify({
      activeServiceId: 'svc-1',
      generation: 1,
      emailLinkState: 'available',
      lastSentAt: null,
      failing: null,
      services: [{ id: 'svc-1', provider: 'brevo', label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, tlsMode: 'starttls', region: null, fromEmail: 'noreply@zentra.example', fromName: 'Zentra', hasSecret: true, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    }))
  })
  await page.goto('/login?mode=create')

  await page.getByLabel('Your name').fill('Sam Lee')
  await page.getByLabel('Email address').fill('sam@example.com')
  await page.getByLabel('Password').fill('long-enough-1')
  await page.getByRole('button', { name: 'Create account', exact: true }).click()

  await expect(page).not.toHaveURL(/\/login/)
  await expect(page.getByText('Check your email for a link to finish your account.')).toHaveCount(0)
})
