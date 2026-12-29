import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import type { Page } from '@playwright/test'

function mockTokenDigest(token: string): string {
  const chunks: string[] = []
  for (let i = 0; i < 8; i += 1) {
    let h = (2166136261 ^ (i * 16777619)) >>> 0
    for (let j = 0; j < token.length; j += 1) {
      h = Math.imul(h ^ token.charCodeAt(j), 16777619) >>> 0
    }
    chunks.push(h.toString(16).padStart(8, '0'))
  }
  return chunks.join('')
}

async function expectVerticallyCentered(page: Page) {
  const metrics = await page.evaluate(() => {
    const panel = document.querySelector('.login-form-side')?.getBoundingClientRect()
    const state = document.querySelector('.invite-state')?.getBoundingClientRect()
    if (!panel || !state) return null
    return {
      panelCenter: panel.top + panel.height / 2,
      stateCenter: state.top + state.height / 2,
      panelHeight: panel.height,
    }
  })
  expect(metrics).not.toBeNull()
  // Allow modest tolerance for the bottom legal line and font metrics.
  expect(Math.abs(metrics!.stateCenter - metrics!.panelCenter)).toBeLessThan(metrics!.panelHeight * 0.1)
}

const VALID_TOKEN = 'B'.repeat(43)
const INVITE_SESSION_KEY = 'zentra.pending-invite-token'

async function seedMockInvite(
  page: Page,
  options: { email?: string; status?: 'pending' | 'expired' | 'cancelled' | 'accepted'; token?: string } = {},
) {
  const workspaceId = 'mock-workspace-acme'
  const token = options.token ?? VALID_TOKEN
  const email = options.email ?? 'sam@example.com'
  const status = options.status ?? 'pending'
  const digest = mockTokenDigest(token)
  const now = Date.now()

  await page.goto('/login')
  await page.evaluate(({ keys, workspaceId, email, status, digest, now }) => {
    const data = {
      workspaces: [{ id: workspaceId, name: 'Acme Security', createdAt: new Date(now - 86_400_000).toISOString() }],
      members: [{
        id: 'membership-owner',
        workspaceId,
        userId: 'mock-owner',
        email: 'alex@example.com',
        name: 'Alex Morgan',
        role: 'owner',
        status: 'active',
        isDefault: true,
        createdAt: new Date(now - 86_400_000).toISOString(),
      }],
      joinCodes: [],
      emailInvites: [{
        id: 'invite-acme-1',
        workspaceId,
        email,
        role: 'reviewer',
        generation: 1,
        createdAt: new Date(now - 3600_000).toISOString(),
        expiresAt: new Date(now + (status === 'expired' ? -3600_000 : 6 * 86_400_000)).toISOString(),
        status,
        delivery: { state: 'none', failureCode: null, updatedAt: null, service: null },
        digest,
        creatorName: 'Alex Morgan',
      }],
    }
    localStorage.setItem(keys.workspaces, JSON.stringify(data))
    localStorage.setItem(keys.policies, '[]')
    localStorage.removeItem(keys.auth)
    sessionStorage.clear()
  }, { keys: mockKeys, workspaceId, email, status, digest, now })

  return { workspaceId, token }
}

test.describe('invite link landing page', () => {
  test('strips the token from the URL, keeps it in sessionStorage, and signs in before accepting @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses seeded mock invite')
    const { workspaceId, token } = await seedMockInvite(page, { email: 'sam@example.com' })

    await page.goto(`/invite#token=${token}`)
    await expect(page).toHaveURL(/\/invite$/)
    await expect(page.getByRole('heading', { name: 'Sign in to join Acme Security' })).toBeVisible()
    await expect(page.getByText('Alex Morgan invited you. Use your account for s••@example.com. You’ll see the invitation next.')).toBeVisible()

    // Token is in sessionStorage only, never localStorage.
    const stored = await page.evaluate((key) => ({
      session: sessionStorage.getItem(key),
      localDump: JSON.stringify(localStorage),
    }), INVITE_SESSION_KEY)
    expect(stored.session).toBe(token)
    expect(stored.localDump).not.toContain(token)

    // Sign in and verify screen 3.4 shows (does NOT auto-join).
    await page.getByLabel('Email address').fill('sam@example.com')
    await page.getByLabel('Password').fill('password123')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByRole('heading', { name: 'Join Acme Security?' })).toBeFocused()
    await expect(page.getByText('You’ll join as a Reviewer')).toBeVisible()
    await expectVerticallyCentered(page)

    // Clicking Accept joins the workspace and clears the pending token.
    await page.getByRole('button', { name: 'Accept invitation' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBeNull()
  })

  test('wrong account shows 3.5, Sign out and continue returns to 3.3, Stay signed in clears token @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses seeded mock invite')
    const { token } = await seedMockInvite(page, { email: 'sam@example.com' })

    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ id: 'mock-riley', name: 'Riley Chen', email: 'riley@example.com' }))
    }, mockKeys.auth)

    await page.goto(`/invite#token=${token}`)
    await expect(page.getByRole('heading', { name: 'This invitation is for another address' })).toBeFocused()
    await expect(page.getByText('It’s for s••@example.com, but you’re signed in as riley@example.com.')).toBeVisible()
    await expectVerticallyCentered(page)

    await page.getByRole('button', { name: 'Sign out and continue' }).click()
    await expect(page.getByRole('heading', { name: 'Sign in to join Acme Security' })).toBeVisible()
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBe(token)

    // Sign back in as wrong account and choose Stay signed in -> clears token.
    await page.getByLabel('Email address').fill('riley@example.com')
    await page.getByLabel('Password').fill('password123')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'This invitation is for another address' })).toBeVisible()
    await page.getByRole('button', { name: 'Stay signed in' }).click()
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBeNull()
  })

  test('expired, cancelled, accepted and bad links all show the same 3.13 page @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses seeded mock invite')
    for (const status of ['expired', 'cancelled', 'accepted'] as const) {
      const { token } = await seedMockInvite(page, { status })
      await page.goto(`/invite#token=${token}`)
      await expect(page.getByRole('heading', { name: 'This invite link doesn’t work' })).toBeFocused()
      await expectVerticallyCentered(page)
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'I have a join code' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'I have a join code' })).toHaveAttribute('href', '/')
      expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBeNull()
    }
    await page.goto('/invite#token=invalid')
    await expect(page.getByRole('heading', { name: 'This invite link doesn’t work' })).toBeVisible()
  })

  test('works on phone with no horizontal overflow @mobile @a11y', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses seeded mock invite')
    const { token } = await seedMockInvite(page, { email: 'sam@example.com' })
    await page.goto(`/invite#token=${token}`)
    await expect(page.getByRole('heading', { name: 'Sign in to join Acme Security' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(overflow).toBe(false)
  })

  test('opening a second link in the same tab replaces the invitation and clears the address bar @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses seeded mock invites')
    const firstToken = 'C'.repeat(43)
    const secondToken = 'D'.repeat(43)
    const firstDigest = mockTokenDigest(firstToken)
    const secondDigest = mockTokenDigest(secondToken)
    const now = Date.now()

    await page.goto('/login')
    await page.evaluate(({ keys, firstDigest, secondDigest, now }) => {
      const data = {
        workspaces: [
          { id: 'ws-alpha', name: 'Alpha Team', createdAt: new Date(now - 86_400_000).toISOString() },
          { id: 'ws-beta', name: 'Beta Team', createdAt: new Date(now - 86_400_000).toISOString() },
        ],
        members: [],
        joinCodes: [],
        emailInvites: [
          {
            id: 'inv-alpha', workspaceId: 'ws-alpha', email: 'sam@example.com', role: 'reviewer', generation: 1,
            createdAt: new Date(now - 3600_000).toISOString(), expiresAt: new Date(now + 6 * 86_400_000).toISOString(),
            status: 'pending', delivery: { state: 'none', failureCode: null, updatedAt: null, service: null },
            digest: firstDigest, creatorName: 'Alex Alpha',
          },
          {
            id: 'inv-beta', workspaceId: 'ws-beta', email: 'pat@example.com', role: 'reviewer', generation: 1,
            createdAt: new Date(now - 3600_000).toISOString(), expiresAt: new Date(now + 6 * 86_400_000).toISOString(),
            status: 'pending', delivery: { state: 'none', failureCode: null, updatedAt: null, service: null },
            digest: secondDigest, creatorName: 'Blake Beta',
          },
        ],
      }
      localStorage.setItem(keys.workspaces, JSON.stringify(data))
      localStorage.setItem(keys.policies, '[]')
      localStorage.removeItem(keys.auth)
      sessionStorage.clear()
    }, { keys: mockKeys, firstDigest, secondDigest, now })

    await page.goto(`/invite#token=${firstToken}`)
    await expect(page.getByRole('heading', { name: 'Sign in to join Alpha Team' })).toBeVisible()
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBe(firstToken)

    // Simulate opening a second link in the same tab (fires hashchange without reloading).
    await page.evaluate((token) => { window.location.hash = `token=${token}` }, secondToken)
    await expect(page).toHaveURL(/\/invite$/)
    await expect(page.getByRole('heading', { name: 'Sign in to join Beta Team' })).toBeVisible()
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBe(secondToken)

    // A malformed second fragment clears the stored token and shows 3.13.
    await page.evaluate(() => { window.location.hash = 'token=invalid' })
    await expect(page).toHaveURL(/\/invite$/)
    await expect(page.getByRole('heading', { name: 'This invite link doesn’t work' })).toBeVisible()
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBeNull()
  })

  test('clears the pending invite token on session expiry and account switch, keeping signed-out sign-in @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'uses seeded mock auth events')
    const { token } = await seedMockInvite(page, { email: 'sam@example.com' })

    // Signed in as Riley -> session expires -> pending token cleared.
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ id: 'mock-riley', name: 'Riley Chen', email: 'riley@example.com' }))
    }, mockKeys.auth)
    await page.goto(`/invite#token=${token}`)
    await expect(page.getByRole('heading', { name: 'This invitation is for another address' })).toBeVisible()
    expect(await page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBe(token)

    await page.evaluate((key) => {
      localStorage.removeItem(key)
      window.dispatchEvent(new CustomEvent('policy-desk:auth', { detail: null }))
    }, mockKeys.auth)
    await expect.poll(() => page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBeNull()

    // Signed in as Riley -> switches straight to another account -> pending token cleared.
    await page.evaluate(({ key, inviteKey, token }) => {
      localStorage.setItem(key, JSON.stringify({ id: 'mock-riley', name: 'Riley Chen', email: 'riley@example.com' }))
      sessionStorage.setItem(inviteKey, token)
    }, { key: mockKeys.auth, inviteKey: INVITE_SESSION_KEY, token })
    await page.goto('/')
    await expect(page.getByText('Signed in as riley@example.com')).toBeVisible()
    await page.evaluate((key) => {
      const nextUser = { id: 'mock-other', name: 'Other Person', email: 'other@example.com' }
      localStorage.setItem(key, JSON.stringify(nextUser))
      window.dispatchEvent(new CustomEvent('policy-desk:auth', { detail: nextUser }))
    }, mockKeys.auth)
    await expect.poll(() => page.evaluate((key) => sessionStorage.getItem(key), INVITE_SESSION_KEY)).toBeNull()
  })
})

test('an invite link offers account creation when registration is closed @regression', async ({ page, mode }) => {
  test.skip(mode !== 'mock', 'uses seeded mock invite')
  const { token } = await seedMockInvite(page)
  await page.evaluate(() => localStorage.setItem('zentra.mock.auth.capabilities', JSON.stringify({
    registration: 'inviteOrCode',
    emailLinkState: 'available',
  })))

  await page.goto(`/invite#token=${token}`)
  await page.getByRole('button', { name: 'Create one' }).click()
  await expect(page.getByRole('heading', { name: 'Join Acme Security' })).toBeVisible()
  await expect(page.getByText(/The invitation is for s••@example.com/)).toBeVisible()
  await expect(page.getByLabel('Join code')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create account and join' })).toBeVisible()
})
