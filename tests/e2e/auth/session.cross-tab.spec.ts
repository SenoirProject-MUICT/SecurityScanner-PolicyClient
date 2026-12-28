import { Buffer } from 'node:buffer'
import type { Page } from '@playwright/test'
import { apiSessionStorageKey } from '../../../apps/client/src/libs/auth/session'
import { expect, test } from '../support/fixtures'
import { fakeWhatsNew } from '../support/releases'
import { signIn } from '../support/stack-team'

const ada = { id: 'ada', name: 'Ada', email: 'ada@example.com' }
const sam = { id: 'sam', name: 'Sam', email: 'sam@example.com' }

function session(user: typeof ada, expiresAt: number) {
  const claims = Buffer.from(JSON.stringify({ sub: user.id, session_id: user.id, exp: expiresAt })).toString('base64url')
  return { accessToken: `mock.${claims}.signature`, refreshToken: `mock-${user.id}-${expiresAt}`, expiresAt }
}

const initial = session(ada, 1)
const renewed = session(ada, 2)
const replacement = session(sam, 3)
const workspaceSetup = (page: Page) => page.getByRole('heading', { name: 'Set up your workspace' })

async function mockApi(page: Page) {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/setup')) return route.fulfill({ status: 404, json: {} })
    if (path.endsWith('/auth/me')) {
      const user = route.request().headers().authorization === `Bearer ${replacement.accessToken}` ? sam : ada
      return route.fulfill({ json: { user } })
    }
    return route.fulfill({ json: { workspaces: [], invites: [], enabled: false } })
  })
  await fakeWhatsNew(page, { releases: [], unread: null })
}

test.describe('sharing a login between tabs', () => {
  test.skip(({ mode }) => mode !== 'stack', 'requires the API auth client')

  test('clears the current view before loading the new login @regression', async ({ page, context }) => {
    const other = await context.newPage()
    await mockApi(page)
    await mockApi(other)
    await signIn(other, initial)
    await page.goto('/')
    await expect(page.getByText(`Signed in as ${ada.email}`)).toBeVisible()

    const releaseMe = Promise.withResolvers<void>()
    await page.route('**/auth/me', async route => {
      expect(route.request().headers().authorization).toBe(`Bearer ${replacement.accessToken}`)
      await releaseMe.promise
      await route.fallback()
    })
    await other.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
      key: apiSessionStorageKey,
      value: replacement,
    })

    try {
      await expect(page.getByText(`Signed in as ${ada.email}`)).toBeHidden()
    } finally {
      releaseMe.resolve()
    }
    await expect(page.getByText(`Signed in as ${sam.email}`)).toBeVisible()
  })

  for (const change of ['superseded', 'signed out', 'renewed'] as const) {
    test(`handles a pending renewal when the login is ${change} in another tab @regression`, async ({ page, context }) => {
      const other = await context.newPage()
      await mockApi(page)
      await mockApi(other)
      await signIn(other, initial)
      await other.goto('/')
      await expect(workspaceSetup(other)).toBeVisible()

      await page.route('**/auth/me', route => {
        if (route.request().headers().authorization === `Bearer ${initial.accessToken}`) {
          return route.fulfill({ status: 401, json: { detail: 'Sign in again.' } })
        }
        return route.fallback()
      })
      const releaseRefresh = Promise.withResolvers<void>()
      await page.route('**/auth/refresh', async route => {
        await releaseRefresh.promise
        await route.fulfill({ json: { session: renewed } })
      })
      // The newer account may be published before the initial load finishes.
      const replacementPublished = change === 'superseded' ? page.waitForEvent('console', {
        predicate: message => message.text() === 'replacement account loaded',
      }) : null
      if (replacementPublished) {
        await page.addInitScript(() => {
          window.addEventListener('policy-desk:api-auth', event => {
            if ((event as CustomEvent<{ id: string } | null>).detail?.id === 'sam') {
              console.info('replacement account loaded')
            }
          })
        })
      }
      const refreshStarted = page.waitForRequest('**/auth/refresh')
      await page.goto('/')
      await refreshStarted

      const expected = change === 'signed out' ? null : change === 'superseded' ? replacement : renewed
      const refreshFinished = page.waitForResponse('**/auth/refresh')
      try {
        if (expected) {
          await other.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
            key: apiSessionStorageKey,
            value: expected,
          })
          await replacementPublished
        } else {
          await other.getByRole('button', { name: 'Sign out' }).click()
          await expect(other.getByLabel('Email address')).toBeVisible()
        }
      } finally {
        releaseRefresh.resolve()
      }
      await (await refreshFinished).finished()

      // Let the requesting tab settle before checking the shared session.
      await expect(page.getByRole('button', { name: 'Try again' })
        .or(page.getByLabel('Email address')).or(workspaceSetup(page))).toBeVisible()
      expect(await other.evaluate(key => localStorage.getItem(key), apiSessionStorageKey))
        .toBe(expected ? JSON.stringify(expected) : null)
      if (change === 'signed out') {
        await expect(page.getByLabel('Email address')).toBeVisible()
      } else {
        const user = change === 'superseded' ? sam : ada
        await expect(page.getByText(`Signed in as ${user.email}`)).toBeVisible()
        if (change === 'renewed') await expect(other.getByText(`Signed in as ${ada.email}`)).toBeVisible()
      }
    })
  }
})
