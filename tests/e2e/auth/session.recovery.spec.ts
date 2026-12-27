import { expect, test } from '../support/fixtures'
import { fakeWhatsNew } from '../support/releases'
import { signIn } from '../support/stack-team'
import { apiSessionStorageKey } from '../../../apps/client/src/libs/auth/session'

// Use the API-mode bundle with mocked network responses. The mock-mode
// auth service never sends a bearer or makes a refresh request.
test.describe('recovering a stored login', () => {
  test.beforeEach(async ({ mode, page }) => {
    test.skip(mode !== 'stack', 'requires the API auth client')
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/setup')) return route.fulfill({ status: 404, json: {} })
      return route.fulfill({ json: { workspaces: [], invites: [], enabled: false } })
    })
    await fakeWhatsNew(page, { releases: [], unread: null })
    await signIn(page, { accessToken: 'initial', refreshToken: 'renew', expiresAt: 1 })
  })

  for (const endpoint of ['me', 'refresh']) {
    for (const failure of [503, 'offline']) {
      test(`${endpoint} ${failure} keeps the login for retry @regression`, async ({ page }) => {
        let recovered = false
        await page.route('**/auth/me', route => {
          if (recovered && (endpoint === 'me' || route.request().headers().authorization === 'Bearer renewed')) {
            return route.fulfill({ json: { user: { id: 'ada', name: 'Ada', email: 'ada@example.com' } } })
          }
          if (endpoint === 'refresh') return route.fulfill({ status: 401, json: { detail: 'Sign in again.' } })
          return route.fallback()
        })
        await page.route(`**/auth/${endpoint}`, route => {
          if (recovered) {
            if (endpoint === 'me') return route.fallback()
            return route.fulfill({ json: { session: { accessToken: 'renewed', refreshToken: 'next', expiresAt: 2 } } })
          }
          return failure === 'offline' ? route.abort('connectionfailed') : route.fulfill({ status: 503, json: { detail: 'Service unavailable.' } })
        })
        await page.goto('/')
        const retry = page.getByRole('button', { name: 'Try again' })
        await expect(retry).toBeVisible()
        expect(await page.evaluate(key => localStorage.getItem(key), apiSessionStorageKey)).not.toBeNull()
        recovered = true
        await retry.click()
        await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()
      })
    }
  }

  test('maintenance keeps owner sign-in available @regression', async ({ page }) => {
    const detail = { reason: 'maintenance', message: 'Updates in progress.' }
    await page.route('**/auth/me', route => route.fulfill({ status: 503, json: { detail } }))
    await page.route('**/maintenance', route => route.fulfill({ json: { enabled: true, ...detail } }))
    await page.goto('/')
    await expect(page.getByText(detail.message)).toBeVisible()
    await page.getByRole('link', { name: 'Sign in' }).click()
    await expect(page.getByLabel('Email address')).toBeVisible()
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  })

  test('sign out on the retry page works offline @regression', async ({ page }) => {
    await page.route('**/auth/me', route => route.abort('connectionfailed'))
    await page.route('**/auth/sign-out', route => route.abort('connectionfailed'))
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    const signOut = page.getByRole('button', { name: 'Sign out' })
    await expect(signOut).toBeVisible()
    await signOut.click()
    await expect(page.getByLabel('Email address')).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), apiSessionStorageKey)).toBeNull()
  })

  // The client gives a renewal ten seconds. It is the browser's own request timeout, which
  // page.clock does not drive, so these two wait it out.
  test('a renewal that never answers keeps the login @regression', async ({ page }) => {
    await page.route('**/auth/me', route => route.fulfill({ status: 401, json: { detail: 'Sign in again.' } }))
    await page.route('**/auth/refresh', () => {})
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate(key => localStorage.getItem(key), apiSessionStorageKey)).not.toBeNull()
  })

  test('sign out on the retry page finishes when the renewal never answers @regression', async ({ page }) => {
    await page.route('**/auth/me', route => route.abort('connectionfailed'))
    await page.route('**/auth/sign-out', route => route.fulfill({ status: 401, json: { detail: 'Sign in again.' } }))
    await page.route('**/auth/refresh', () => {})
    await page.goto('/')
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByLabel('Email address')).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate(key => localStorage.getItem(key), apiSessionStorageKey)).toBeNull()
  })

  test('a refused refresh still signs out @regression', async ({ page }) => {
    await page.route('**/auth/{me,refresh}', route => route.fulfill({ status: 401, json: { detail: 'Sign in again.' } }))
    await page.goto('/')
    await expect(page).toHaveURL(/\/login/)
    expect(await page.evaluate(key => localStorage.getItem(key), apiSessionStorageKey)).toBeNull()
  })
})
