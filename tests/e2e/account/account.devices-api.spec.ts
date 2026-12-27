import { expect, test, uniqueId } from '../support/fixtures'
import { fakeWhatsNew } from '../support/releases'
import { api } from '../support/stack'
import { apiSignUp, signIn } from '../support/stack-team'

// The client against the API: the mock-mode auth service (account.devices.spec.ts) never makes a request.
test.describe('Signed-in devices and the API', () => {
  const now = new Date().toISOString()
  const item = (id: string, deviceLabel: string, isCurrent = false) => ({ id, deviceLabel, createdAt: now, lastActiveAt: now, activityBasis: 'request', isCurrent })

  test('reads pages of 25 with the cursor and signs out by id, then all others @regression', async ({ mode, page }) => {
    test.skip(mode !== 'stack', 'requires the API auth client')
    const asked: string[] = []
    let devices = [item('one', 'Chrome on macOS', true), item('two', 'Safari on iPhone'), item('three', 'Firefox on Windows')]
    await page.route('**/api/v1/**', (route) => {
      const url = new URL(route.request().url())
      const path = url.pathname.replace('/api/v1', '')
      const method = route.request().method()
      if (path === '/auth/me') return route.fulfill({ json: { user: { id: 'ada', name: 'Ada', email: 'ada@example.com', avatarUrl: null } } })
      if (path.startsWith('/auth/me/sessions')) {
        asked.push(`${method} ${path}${url.search}`)
        if (method === 'GET') {
          const second = url.searchParams.get('after') === 'next-page'
          const items = second ? devices.slice(2) : devices.slice(0, 2)
          return route.fulfill({ json: { items, nextCursor: !second && devices.length > 2 ? 'next-page' : null, currentSessionId: 'one' } })
        }
        if (path.endsWith('/others')) {
          devices = devices.filter((device) => device.isCurrent)
          return route.fulfill({ json: { revokedCount: 1 } })
        }
        devices = devices.filter((device) => !path.endsWith(`/${device.id}`))
        return route.fulfill({ status: 204 })
      }
      if (path === '/setup') return route.fulfill({ status: 404, json: {} })
      return route.fulfill({ json: { workspaces: [], invites: [], enabled: false } })
    })
    await fakeWhatsNew(page, { releases: [], unread: null })
    await signIn(page, { accessToken: 'token', refreshToken: 'renew', expiresAt: 4_000_000_000 })
    await page.goto('/?settings=account')

    const section = page.getByRole('region', { name: 'Where you’re signed in' })
    await expect(section.getByRole('listitem')).toHaveCount(2)
    await section.getByRole('button', { name: 'Show more' }).click()
    await expect(section.getByRole('listitem')).toHaveCount(3)
    expect(asked).toEqual(['GET /auth/me/sessions?limit=25', 'GET /auth/me/sessions?limit=25&after=next-page'])

    await section.getByRole('button', { name: 'Sign out Safari on iPhone' }).click()
    await expect(section.getByRole('status')).toHaveText('Safari on iPhone is signed out.')
    await expect(section.getByRole('listitem')).toHaveCount(2)
    expect(asked).toContain('DELETE /auth/me/sessions/two')

    await section.getByRole('button', { name: 'Sign out all other devices' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out 1 device' }).click()
    await expect(section.getByText('You’re not signed in anywhere else.')).toBeVisible()
    expect(asked).toContain('DELETE /auth/me/sessions/others')
  })

  test('lists the real sessions and ends the other one @regression', async ({ mode, page }) => {
    test.skip(mode !== 'stack', 'requires the real API')
    const email = `e2e-devices-${uniqueId()}@example.com`
    const here = await apiSignUp('E2E devices', email, 'devices-password-1')
    const elsewhere = await api('POST', '/auth/sign-in', undefined, { email, password: 'devices-password-1' })
    expect(elsewhere.status).toBe(200)
    await signIn(page, here.session)
    await page.goto('/?settings=account')

    const section = page.getByRole('region', { name: 'Where you’re signed in' })
    await expect(section.getByRole('listitem')).toHaveCount(2)
    await expect(section.getByRole('listitem').first()).toContainText('This device')
    await section.getByRole('listitem').nth(1).getByRole('button', { name: /^Sign out / }).click()

    await expect(section.getByRole('status')).toContainText('is signed out.')
    await expect(section.getByRole('listitem')).toHaveCount(1)
    await expect(section.getByText('You’re not signed in anywhere else.')).toBeVisible()
    expect((await api('GET', '/auth/me', elsewhere.body.session.accessToken)).status).toBe(401)
  })
})
