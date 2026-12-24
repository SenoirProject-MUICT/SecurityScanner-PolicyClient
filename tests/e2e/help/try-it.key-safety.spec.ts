import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page, Route } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import {
  answer, API_CALLS, holdApi, keyField, manyPolicies, mockApi, openTryIt, reply, SAMPLE_KEY, scannerBody, send, sendButton, tryHeading,
} from '../support/try-it'

/** Everything a script or a later visitor could read back. */
async function everythingKept(page: Page) {
  const inPage = await page.evaluate(async () => JSON.stringify({
    local: { ...localStorage },
    session: { ...sessionStorage },
    cookie: document.cookie,
    history: history.state,
    title: document.title,
    databases: (await indexedDB.databases()).map((database) => database.name),
    caches: await caches.keys(),
  }))
  // The markup too: an input's value attribute would put the key in a saved or recorded page.
  return inPage + await page.content() + page.url() + JSON.stringify(await page.context().cookies())
}

const emptyAgain = async (page: Page) => {
  await expect(keyField(page)).toHaveValue('')
  await expect(reply(page).getByRole('heading', { name: 'Send your first call' })).toBeVisible()
}

const topicNav = (page: Page) => page.getByRole('navigation', { name: 'API pages' })

test.describe('Try it: the key stays on the page', () => {
  test.skip(({ mode }) => mode !== 'mock', 'The replies are mocked.')

  test('it is masked, and is in no address, storage, markup or console after a call @smoke', async ({ page }) => {
    const logged: string[] = []
    page.on('console', (message) => logged.push(message.text()))
    page.on('pageerror', (error) => logged.push(String(error)))
    await mockApi(page, { body: scannerBody(), headers: { etag: 'W/"one"' } })
    await openTryIt(page)

    await expect(keyField(page)).toHaveAttribute('type', 'password')
    // Browsers ignore “off” on a password field and may fill in the visitor’s sign-in password.
    await expect(keyField(page)).toHaveAttribute('autocomplete', 'new-password')
    await expect(keyField(page)).toHaveAttribute('data-sentry-mask', 'true')
    await expect(keyField(page)).toHaveAttribute('spellcheck', 'false')
    await send(page)
    await expect(reply(page)).toContainText('2 policies')

    expect(await everythingKept(page)).not.toContain(SAMPLE_KEY)
    expect(logged.join('\n')).not.toContain(SAMPLE_KEY)

    await page.getByRole('button', { name: 'Show', exact: true }).click()
    await expect(keyField(page)).toHaveAttribute('type', 'text')
    await expect(keyField(page)).toHaveAttribute('autocomplete', 'off')
    await page.getByRole('button', { name: 'Hide', exact: true }).click()
    await expect(keyField(page)).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(keyField(page)).toHaveValue('')
    await expect(sendButton(page)).toBeDisabled()
    expect(await everythingKept(page)).not.toContain(SAMPLE_KEY)
  })

  test('the call carries the key and nothing from the signed-in session @smoke', async ({ page }) => {
    // The options fetch is given decide what the browser may attach and where it may follow.
    await page.addInitScript(() => {
      const real = window.fetch
      const seen: RequestInit[] = []
      Object.assign(window, { __calls: seen })
      window.fetch = (input, init) => {
        if (String(input).includes('/scanner/policies')) seen.push({ ...init, signal: undefined })
        return real(input, init)
      }
    })
    await openMockWorkspace(page)
    await page.context().addCookies([{ name: 'session', value: 'signed-in', url: 'http://localhost:8000' }])
    const api: string[] = []
    page.on('request', (request) => { if (request.url().includes('/api/v1/')) api.push(request.url()) })
    const calls = await mockApi(page, { body: scannerBody() })
    await openTryIt(page)
    await send(page)
    await expect(reply(page)).toContainText('2 policies')

    const sent = await page.evaluate(() => (window as unknown as { __calls: RequestInit[] }).__calls)
    expect(sent).toMatchObject([{ credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }])
    const headers = await calls[0].allHeaders()
    expect(headers.authorization).toBe(`Bearer ${SAMPLE_KEY}`)
    expect(headers.cookie).toBeUndefined()
    // Only the call the visitor asked for: no workspace, account or session request.
    expect(api).toHaveLength(1)
  })

  test('a redirect is not followed, so the key reaches no other host @regression', async ({ page }) => {
    // A real server: route handlers are not called for the target of a redirect.
    const elsewhere: string[] = []
    const other = createServer((request, response) => {
      elsewhere.push(`${request.method} ${request.url}`)
      response.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' })
      response.end('{}')
    })
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    try {
      const location = `http://127.0.0.1:${(other.address() as AddressInfo).port}/api`
      await page.route(API_CALLS, (route) => route.fulfill({ status: 307, headers: { 'access-control-allow-origin': '*', location } }))
      await openTryIt(page)
      await send(page)

      await expect(reply(page).getByRole('alert')).toBeVisible()
      expect(elsewhere).toEqual([])
      await expect(reply(page).getByRole('alert')).toContainText('No answer from the server')
    } finally {
      other.close()
    }
  })

  test('a reply that repeats the key does not show or save it', async ({ page }) => {
    await mockApi(page, { body: { ...manyPolicies(60), echo: `Bearer ${SAMPLE_KEY}` } })
    await openTryIt(page)
    await send(page)
    await reply(page).getByRole('button', { name: 'Show all' }).click()

    await expect(reply(page).locator('pre')).toContainText('"echo": "Bearer (your key)"')
    await expect(reply(page)).not.toContainText(SAMPLE_KEY)
    const downloading = page.waitForEvent('download')
    await reply(page).getByRole('button', { name: 'Download .json' }).click()
    expect(await readFile(await (await downloading).path(), 'utf8')).not.toContain(SAMPLE_KEY)
  })

  test('leaving for another help page and coming back finds it gone @smoke', async ({ page }) => {
    await mockApi(page, { body: scannerBody() })
    await openTryIt(page)
    await send(page)
    await expect(reply(page)).toContainText('2 policies')

    await topicNav(page).getByRole('link', { name: 'All policies' }).click()
    await expect(tryHeading(page)).toHaveCount(0)
    await page.goBack()
    await emptyAgain(page)
  })

  test('a reload, or Back from another site, finds it gone', async ({ page }) => {
    await mockApi(page, { body: scannerBody() })
    await openTryIt(page)
    await send(page)
    await expect(reply(page)).toContainText('2 policies')
    await page.reload()
    await emptyAgain(page)

    await send(page)
    await expect(reply(page)).toContainText('2 policies')
    await page.goto('about:blank')
    await page.goBack()
    await emptyAgain(page)
  })

  // Headless browsers do not keep pages for Back, so the events a kept page gets are sent by hand.
  for (const [event, persisted] of [['pagehide', false], ['pagehide', true], ['pageshow', true]] as const) {
    test(`${event} (persisted: ${persisted}) clears the key and the reply`, async ({ page }) => {
      await mockApi(page, { body: scannerBody() })
      await openTryIt(page)
      await send(page)
      await expect(reply(page)).toContainText('2 policies')

      await page.evaluate(([type, kept]) => window.dispatchEvent(new PageTransitionEvent(type as string, { persisted: kept as boolean })), [event, persisted])
      await emptyAgain(page)
      expect(await everythingKept(page)).not.toContain(SAMPLE_KEY)
    })
  }

  test('a call in flight is cancelled when the page is left @regression', async ({ page }) => {
    const calls = await holdApi(page)
    await openTryIt(page)
    await send(page)
    await expect.poll(() => calls.length).toBe(1)

    const failed = page.waitForEvent('requestfailed')
    await topicNav(page).getByRole('link', { name: 'All policies' }).click()
    expect((await failed).url()).toContain('/scanner/policies')
  })

  for (const [name, late] of [
    ['401', { status: 401, body: { detail: 'Not authenticated' } }],
    ['429', { status: 429, headers: { 'retry-after': '30' } }],
    ['ETag', { body: scannerBody(), headers: { etag: 'W/"first-key"' } }],
  ] as const) {
    test(`a late ${name} for a key that was edited does not touch the new one @regression`, async ({ page }) => {
      const routes: Route[] = []
      await page.route(API_CALLS, (route) => { routes.push(route) })
      await openTryIt(page)
      await send(page)
      await expect.poll(() => routes.length).toBe(1)

      const second = `${SAMPLE_KEY}second`
      await keyField(page).fill(second)
      await answer(routes[0], late)

      await expect(reply(page).getByRole('heading', { name: 'Send your first call' })).toBeVisible()
      await expect(keyField(page)).not.toHaveAttribute('aria-invalid')
      await expect(page.getByRole('switch', { name: /Only if changed/ })).toHaveCount(0)
      await sendButton(page).click()
      await expect.poll(() => routes.length).toBe(2)
      expect(await routes[1].request().headerValue('authorization')).toBe(`Bearer ${second}`)
      expect(await routes[1].request().headerValue('if-none-match')).toBeNull()
    })
  }

  test('switching the address cancels the call and drops the reply', async ({ page }) => {
    const calls = await holdApi(page)
    await openTryIt(page)
    await send(page)
    await expect.poll(() => calls.length).toBe(1)

    const failed = page.waitForEvent('requestfailed')
    await page.getByRole('button', { name: 'A page at a time', exact: true }).click()
    await failed
    await expect(reply(page).getByRole('heading', { name: 'Send your first call' })).toBeVisible()
  })

  test('nothing secret is read from the address', async ({ page }) => {
    await openTryIt(page, `?endpoint=list&key=${SAMPLE_KEY}&api=https://elsewhere.example&workspace=1`)

    await expect(keyField(page)).toHaveValue('')
    await expect(page.getByLabel('Workspace ID')).toHaveValue('')
    await expect(page.getByText(/elsewhere\.example/)).toHaveCount(0)
  })

  test('a key pasted into Limit or Offset is gone after Clear, and after Back @regression', async ({ page }) => {
    await openTryIt(page, '?endpoint=list')
    const limit = page.getByLabel('Limit')
    const offset = page.getByLabel('Offset')
    const date = page.getByLabel('On date (optional)')
    const paste = async () => {
      await keyField(page).fill(SAMPLE_KEY)
      await limit.fill(SAMPLE_KEY)
      await offset.fill(SAMPLE_KEY)
    }

    await paste()
    await date.fill('2026-02-01')
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(limit).toHaveValue('50')
    await expect(offset).toHaveValue('0')
    // What was not a key stays.
    await expect(date).toHaveValue('2026-02-01')

    await paste()
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(keyField(page)).toHaveValue('')
    await expect(limit).toHaveValue('50')
    await expect(offset).toHaveValue('0')
    expect(await everythingKept(page)).not.toContain(SAMPLE_KEY)
  })

  test('a key pasted into another field is left out of the copied command', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.route(API_CALLS, (route) => route.abort())
    await openTryIt(page)
    await send(page)
    await page.getByLabel('On date (optional)').fill(SAMPLE_KEY)
    await reply(page).getByRole('button', { name: 'Copy as curl instead' }).click()
    await expect(reply(page).getByRole('button', { name: 'Copied' })).toBeVisible()

    const command = await page.evaluate(() => navigator.clipboard.readText())
    expect(command).toContain('/scanner/policies"')
    expect(command).not.toContain(SAMPLE_KEY)
  })

  test('a key pasted into another field is not put in an address', async ({ page }) => {
    const calls = await mockApi(page)
    await openTryIt(page)
    await keyField(page).fill(SAMPLE_KEY)
    await page.getByLabel('On date (optional)').fill(SAMPLE_KEY)

    await expect(page.getByText('That looks like a key.')).toBeVisible()
    await expect(sendButton(page)).toBeDisabled()
    expect(calls).toHaveLength(0)
  })
})
