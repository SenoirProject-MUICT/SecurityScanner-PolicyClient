import { readFile } from 'node:fs/promises'
import { expect, test } from '../support/fixtures'
import { switchLanguage } from '../support/help'
import {
  answer, API_CALLS, holdApi, keyField, listBody, manyPolicies, mockApi, openTryIt, reply,
  SAMPLE_KEY, SAMPLE_WORKSPACE, scannerBody, send, sendButton,
} from '../support/try-it'

const title = (page: Parameters<typeof reply>[0], name: string) => reply(page).getByRole('heading', { name })
const sentUrl = (url: string) => { const { pathname, search } = new URL(url); return pathname + search }

test.describe('Try it: what the reply area shows', () => {
  test.skip(({ mode }) => mode !== 'mock', 'The replies are mocked; the real server is in try-it.stack.spec.ts.')

  test('before the first send it says what to do, and Send waits for a key @smoke', async ({ page }) => {
    const calls = await mockApi(page)
    await openTryIt(page)

    await expect(title(page, 'Send your first call')).toBeVisible()
    await expect(reply(page).getByRole('link', { name: 'Where do I get a key?' })).toHaveAttribute('href', '/help/api#get-a-key')
    await expect(sendButton(page)).toBeDisabled()
    await expect(page.getByText('limit of 30 a minute, unless your server sets another limit.')).toBeVisible()
    await expect(page.getByText(/^GET\s*https?:\/\/\S+\/api\/v1\/scanner\/policies$/)).toBeVisible()
    await keyField(page).fill(SAMPLE_KEY)
    await expect(sendButton(page)).toBeEnabled()
    expect(calls).toHaveLength(0)
  })

  test('a key with a space or an odd character is not sent', async ({ page }) => {
    await openTryIt(page)
    await keyField(page).fill('pdk_live_two words')

    await expect(page.getByText('A key has no spaces or special characters.')).toBeVisible()
    await expect(keyField(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(keyField(page)).toHaveAccessibleDescription(/A key has no spaces or special characters\./)
    await expect(sendButton(page)).toBeDisabled()
  })

  test('while sending it can be cancelled', async ({ page }) => {
    const calls = await holdApi(page)
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('status').getByText('Sending…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sending…' })).toBeDisabled()
    await expect.poll(() => calls.length).toBe(1)
    const failed = page.waitForEvent('requestfailed')
    await reply(page).getByRole('button', { name: 'Cancel' }).click()
    await failed
    await expect(title(page, 'Send your first call')).toBeVisible()
    await expect(sendButton(page)).toBeEnabled()
  })

  test('200 says how many policies came and shows the answer @smoke', async ({ page }) => {
    const calls = await mockApi(page, { body: scannerBody() })
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('status').filter({ hasText: '200' })).toContainText(/200\s*OK\s*\d+ ms · [\d.]+ (B|KB)/)
    await expect(reply(page)).toContainText('2 policies as of 2026-01-20. 1 is in effect.')
    await expect(reply(page).getByRole('link', { name: 'What each field means' })).toHaveAttribute('href', '/help/api#what-comes-back')
    await expect(reply(page).locator('pre')).toContainText('"name": "Require MFA for production deploys"')
    expect(calls.map((call) => [call.method(), sentUrl(call.url())])).toEqual([['GET', '/api/v1/scanner/policies']])
    expect(calls[0].headers().authorization).toBe(`Bearer ${SAMPLE_KEY}`)
  })

  test('the filters become the query', async ({ page }) => {
    const calls = await mockApi(page, { body: scannerBody() })
    await openTryIt(page)
    await page.getByRole('switch', { name: /Only policies in effect/ }).click()
    await page.getByLabel('On date (optional)').fill('2026-02-01')
    await send(page)

    await expect(reply(page)).toContainText('2 policies as of')
    expect(sentUrl(calls[0].url())).toBe('/api/v1/scanner/policies?enabled=true&on=2026-02-01')
  })

  test('200 with no policies says the call worked', async ({ page }) => {
    await mockApi(page, { body: scannerBody([]) })
    await openTryIt(page)
    await send(page)

    await expect(title(page, 'The call worked, and there are no policies')).toBeVisible()
    await expect(reply(page)).toContainText('Drafts and pending ones are never sent.')
    await expect(reply(page).locator('pre')).toContainText('"count": 0')
  })

  test('a long answer shows 200 lines, then all of it, and downloads whole', async ({ page }) => {
    const body = manyPolicies(100)
    await mockApi(page, { body })
    await openTryIt(page)
    await send(page)

    const lines = JSON.stringify(body, null, 2).split('\n').length
    await expect(reply(page)).toContainText(`200 of ${lines.toLocaleString('en-US')} lines`)
    await expect(reply(page)).toContainText('Showing the first 200 lines')
    await expect(reply(page).locator('pre')).not.toContainText('Sample policy 100')

    const downloading = page.waitForEvent('download')
    await reply(page).getByRole('button', { name: 'Download .json' }).click()
    const download = await downloading
    expect(download.suggestedFilename()).toBe('policies.json')
    expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toEqual(body)

    await reply(page).getByRole('button', { name: 'Show all' }).click()
    await expect(reply(page).locator('pre')).toContainText('"name": "Sample policy 100"')
    await expect(reply(page).getByRole('button', { name: 'Show all' })).toHaveCount(0)
  })

  test('304 after sending the last ETag, and it can be sent without', async ({ page }) => {
    const etag = 'W/"sha256:sample"'
    const calls = await mockApi(page, { body: scannerBody(), headers: { etag } }, { status: 304, headers: { etag } }, { body: scannerBody(), headers: { etag } })
    await openTryIt(page)
    const onlyIfChanged = page.getByRole('switch', { name: /Only if changed/ })
    await expect(onlyIfChanged).toHaveCount(0)
    await send(page)
    await onlyIfChanged.click()
    await sendButton(page).click()

    await expect(title(page, 'Nothing changed since your last call')).toBeVisible()
    await expect(reply(page).getByRole('status').filter({ hasText: '304' })).toContainText('Not Modified')
    expect(calls[1].headers()['if-none-match']).toBe(etag)

    await reply(page).getByRole('button', { name: 'Send without the ETag' }).click()
    await expect(reply(page)).toContainText('2 policies as of')
    expect(calls[2].headers()['if-none-match']).toBeUndefined()
    await expect(onlyIfChanged).not.toBeChecked()
  })

  test('the ETag is forgotten with the key that got it', async ({ page }) => {
    const calls = await mockApi(page, { body: scannerBody(), headers: { etag: 'W/"one"' } })
    await openTryIt(page)
    const onlyIfChanged = page.getByRole('switch', { name: /Only if changed/ })

    await send(page)
    await onlyIfChanged.click()
    await keyField(page).fill(`${SAMPLE_KEY}2`)
    await expect(onlyIfChanged).toHaveCount(0)
    await sendButton(page).click()
    await expect.poll(() => calls.length).toBe(2)
    expect(calls[1].headers()['if-none-match']).toBeUndefined()

    await expect(onlyIfChanged).toBeVisible()
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(onlyIfChanged).toHaveCount(0)
  })

  test('401 says the key was not accepted and marks the field', async ({ page }) => {
    await mockApi(page, { status: 401, body: { detail: 'Invalid or missing API key.' } })
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('alert')).toContainText('The server did not accept this key.')
    await expect(reply(page).locator('pre')).toContainText('Invalid or missing API key.')
    await expect(keyField(page)).toHaveAttribute('aria-invalid', 'true')
    await keyField(page).fill(`${SAMPLE_KEY}x`)
    await expect(keyField(page)).not.toHaveAttribute('aria-invalid', 'true')
  })

  test('403 for the wrong kind of key offers the other address and keeps the key', async ({ page }) => {
    await mockApi(page, { status: 403, body: { detail: 'This API key does not have the scope this endpoint needs.' } })
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('alert')).toContainText('“All policies” needs a scanner key.')
    await reply(page).getByRole('button', { name: 'Switch to “A page at a time”' }).click()

    await expect(page).toHaveURL(/\/help\/api\/try\?endpoint=list$/)
    await expect(page.getByRole('button', { name: 'A page at a time', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(keyField(page)).toHaveValue(SAMPLE_KEY)
    await expect(title(page, 'Send your first call')).toBeVisible()
  })

  test('413 says to read in pages', async ({ page }) => {
    await mockApi(page, { status: 413, body: { detail: 'This workspace has more policies than one response can hold (limit 5000). Use the paginated endpoint.' } })
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('alert')).toContainText('Too many policies for one answer.')
    await expect(reply(page).getByRole('button', { name: 'Switch to “A page at a time”' })).toBeVisible()
    await expect(reply(page).locator('pre')).toContainText('limit 5000')
  })

  test('422 names the value to fix', async ({ page }) => {
    await mockApi(page, { status: 422, body: { detail: [{ loc: ['query', 'on'], msg: 'Input should be a valid date' }] } })
    await openTryIt(page)
    await page.getByLabel('On date (optional)').fill('yesterday')
    await send(page)

    await expect(reply(page).getByRole('alert')).toContainText('One of the values is wrong. Check the date: use YYYY-MM-DD.')
  })

  test('429 counts down from Retry-After and then Send works again', async ({ page }) => {
    await page.clock.install()
    await mockApi(page, { status: 429, body: { detail: 'This API key is making too many requests. Try again shortly.' }, headers: { 'retry-after': '42' } })
    await openTryIt(page)
    await send(page)

    await expect(title(page, 'Wait 42 seconds')).toBeVisible()
    await expect(reply(page)).toContainText('This key used all its calls for this minute.')
    await expect(sendButton(page)).toBeDisabled()
    await expect(sendButton(page)).toContainText('Send in 42 s')

    await page.clock.runFor(2_000)
    await expect(sendButton(page)).toContainText('Send in 40 s')
    // The heading is what a screen reader hears: it does not change while counting.
    await expect(title(page, 'Wait 42 seconds')).toBeVisible()

    await page.clock.runFor(41_000)
    await expect(title(page, 'You can send again')).toBeVisible()
    await expect(sendButton(page)).toBeEnabled()
    await expect(sendButton(page)).toHaveText('Send')
  })

  test('429 after too many refused tries says so', async ({ page }) => {
    await mockApi(page, { status: 429, body: { detail: 'This API key was rejected too many times. Try again in a few minutes.' }, headers: { 'retry-after': '600' } })
    await openTryIt(page)
    await send(page)

    await expect(title(page, 'Wait 600 seconds')).toBeVisible()
    await expect(reply(page)).toContainText('This key was refused too many times.')
  })

  test('429 from a busy server does not blame the key @regression', async ({ page }) => {
    await mockApi(page, { status: 429, headers: { 'retry-after': '1' }, body: { detail: 'The API is busy. Try again in a moment.' } })
    await openTryIt(page)
    await send(page)

    await expect(reply(page)).toContainText('The server is busy.')
    await expect(reply(page)).not.toContainText('used all its calls')
  })

  test('503 in maintenance can be tried again', async ({ page }) => {
    const calls = await mockApi(page, { status: 503, body: { detail: 'Scheduled maintenance.' }, headers: { 'retry-after': '30' } }, { body: scannerBody() })
    await openTryIt(page)
    await send(page)

    await expect(title(page, 'The server is in maintenance')).toBeVisible()
    await expect(reply(page)).toContainText('Your key is fine. Try again in 30 seconds.')
    await reply(page).getByRole('button', { name: 'Try again' }).click()
    await expect(reply(page)).toContainText('2 policies as of')
    expect(calls).toHaveLength(2)
  })

  test('503 from a busy server is not called maintenance', async ({ page }) => {
    await mockApi(page, { status: 503, body: { detail: 'The API is busy. Try again in a moment.' }, headers: { 'retry-after': '1' } })
    await openTryIt(page)
    await send(page)

    await expect(title(page, 'The server is busy')).toBeVisible()
  })

  test('any other answer shows its status and what the server said', async ({ page }) => {
    await mockApi(page, { status: 400, body: { detail: 'API keys must be sent over HTTPS.' } })
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('status').filter({ hasText: '400' })).toContainText('Bad Request')
    await expect(reply(page).getByRole('alert')).toContainText('The server refused the call.')
    await expect(reply(page).locator('pre')).toContainText('API keys must be sent over HTTPS.')
  })

  test('no answer offers to try again or copy a curl command without the key', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.route(API_CALLS, (route) => route.abort())
    await openTryIt(page)
    await send(page)

    await expect(reply(page).getByRole('alert')).toContainText('No answer from the server')
    await reply(page).getByRole('button', { name: 'Copy as curl instead' }).click()
    await expect(reply(page).getByRole('button', { name: 'Copied' })).toBeVisible()
    const command = await page.evaluate(() => navigator.clipboard.readText())
    expect(command).toMatch(/^curl -sS -H "Authorization: Bearer \$POLICYDESK_API_KEY" "https?:\/\/\S+\/api\/v1\/scanner\/policies"$/)
    expect(command).not.toContain(SAMPLE_KEY)

    await page.unroute(API_CALLS)
    await page.route(API_CALLS, (route) => answer(route, { body: scannerBody() }))
    await reply(page).getByRole('button', { name: 'Try again' }).click()
    await expect(reply(page)).toContainText('2 policies as of')
  })

  test('a server that stays silent is given up on after 30 seconds', async ({ page }) => {
    await page.clock.install()
    const calls = await holdApi(page)
    await openTryIt(page)
    await send(page)
    await expect.poll(() => calls.length).toBe(1)

    await page.clock.runFor(30_000)
    await expect(reply(page).getByRole('alert')).toContainText('No answer from the server')
    await expect(reply(page)).toContainText('30 seconds')
  })

  test('the paged address asks for a workspace and reads one page', async ({ page }) => {
    const calls = await mockApi(page, { body: listBody() })
    await openTryIt(page, '?endpoint=list')
    await expect(page.getByText('limit of 120 a minute')).toBeVisible()
    await keyField(page).fill(SAMPLE_KEY)
    await expect(sendButton(page)).toBeDisabled()
    await page.getByLabel('Workspace ID').fill('my workspace')
    await expect(page.getByText('A workspace ID looks like')).toBeVisible()
    await expect(sendButton(page)).toBeDisabled()
    await page.getByLabel('Workspace ID').fill(SAMPLE_WORKSPACE)
    await sendButton(page).click()

    await expect(reply(page)).toContainText('Showing 1–2 of 2 active policies.')
    await expect(reply(page).getByRole('link', { name: 'What each field means' })).toHaveAttribute('href', '/help/api/list#what-comes-back')
    expect(sentUrl(calls[0].url())).toBe(`/api/v1/workspaces/${SAMPLE_WORKSPACE}/policies?status=active&limit=50&offset=0`)

    await page.getByRole('combobox', { name: 'Status' }).click()
    await page.getByRole('option', { name: 'inactive' }).click()
    await page.getByLabel('Limit').fill('10')
    await page.getByLabel('Offset').fill('5')
    await page.getByLabel('Limit').press('Enter')
    await expect.poll(() => calls.length).toBe(2)
    expect(sentUrl(calls[1].url())).toBe(`/api/v1/workspaces/${SAMPLE_WORKSPACE}/policies?status=inactive&limit=10&offset=5`)
  })

  test('the paged address explains a key from another workspace', async ({ page }) => {
    await mockApi(page, { status: 403, body: { detail: 'This API key cannot access this workspace.' } })
    await openTryIt(page, '?endpoint=list')
    await page.getByLabel('Workspace ID').fill(SAMPLE_WORKSPACE)
    await send(page)

    await expect(reply(page).getByRole('alert')).toContainText('This key belongs to another workspace.')
  })

  test('a workspace ID mistake is tied to its field @a11y', async ({ page }) => {
    await openTryIt(page, '?endpoint=list')
    const workspace = page.getByLabel('Workspace ID')
    await expect(workspace).not.toHaveAttribute('aria-invalid')

    await workspace.fill('123')
    await expect(workspace).toHaveAttribute('aria-invalid', 'true')
    await expect(workspace).toHaveAccessibleDescription(/^A workspace ID looks like/)
  })

  test('the reply is shown as text, whatever it holds @regression', async ({ page }) => {
    const hostile = '<img src=x onerror="window.__ran=1">'
    await mockApi(page, { body: scannerBody([{ ...scannerBody().policies[0], name: hostile }]) })
    await openTryIt(page)
    await send(page)

    await expect(reply(page).locator('pre')).toContainText('<img src=x onerror=')
    await expect(reply(page).locator('img')).toHaveCount(0)
    expect(await page.evaluate(() => (window as { __ran?: number }).__ran)).toBeUndefined()
  })

  test('with Thai active, the key guide link stays in the router and opens the Thai heading', async ({ page }) => {
    await openTryIt(page)
    await switchLanguage(page, 'th')
    const link = reply(page).getByRole('link', { name: 'Where do I get a key?' })
    await expect(link).toHaveAttribute('href', '/help/api#สร้าง-api-key')

    await page.evaluate(() => { (window as { __sameDocument?: boolean }).__sameDocument = true })
    await link.click()
    await expect(page).toHaveURL(/\/help\/api#/)
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(page.getByRole('heading', { level: 3, name: 'สร้าง API Key' })).toBeInViewport()
    expect(await page.evaluate(() => (window as { __sameDocument?: boolean }).__sameDocument)).toBe(true)
  })

  test('with Thai active, the guide links open the Thai headings', async ({ page }) => {
    await mockApi(page, { body: scannerBody() })
    await openTryIt(page)
    await switchLanguage(page, 'th')
    await expect(reply(page).getByRole('link', { name: 'Where do I get a key?' })).toHaveAttribute('href', '/help/api#สร้าง-api-key')

    await send(page)
    const link = reply(page).getByRole('link', { name: 'What each field means' })
    await expect(link).toHaveAttribute('href', '/help/api#สิ่งที่ได้กลับมา')
    await link.click()
    await expect(page.getByRole('heading', { level: 2, name: 'สิ่งที่ได้กลับมา' })).toBeInViewport()
  })
})
