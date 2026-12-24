import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { API_CALLS, holdApi, keyField, mockApi, openTryIt, reply, scannerBody, send, sendButton } from '../support/try-it'

/** Presses a button the way a keyboard user does. */
const press = async (page: Page, name: string) => {
  await reply(page).getByRole('button', { name }).focus()
  await page.keyboard.press('Enter')
}
const clear = (page: Page) => page.getByRole('button', { name: 'Clear', exact: true }).click()
const busy = { status: 503, body: { detail: 'The API is busy. Try again in a moment.' } }

test.describe('Try it: focus after a button in the reply', () => {
  test.skip(({ mode }) => mode !== 'mock', 'The replies are mocked.')

  test('Cancel moves it to Send @a11y', async ({ page }) => {
    await holdApi(page)
    await openTryIt(page)
    await send(page)
    await press(page, 'Cancel')

    await expect(sendButton(page)).toBeFocused()
  })

  test('Try again moves it to Send, after a 503 and after no answer @a11y', async ({ page }) => {
    await mockApi(page, busy)
    await openTryIt(page)
    await send(page)
    await press(page, 'Try again')
    await expect(sendButton(page)).toBeFocused()

    await page.route(API_CALLS, (route) => route.abort())
    await press(page, 'Try again')
    await expect(reply(page).getByRole('alert')).toContainText('No answer from the server')
    await press(page, 'Try again')
    await expect(sendButton(page)).toBeFocused()
  })

  test('Send without the ETag moves it to Send @a11y', async ({ page }) => {
    await mockApi(page, { body: scannerBody(), headers: { etag: 'W/"one"' } }, { status: 304 }, { body: scannerBody() })
    await openTryIt(page)
    await send(page)
    await page.getByRole('switch', { name: /Only if changed/ }).click()
    await sendButton(page).click()
    await press(page, 'Send without the ETag')

    await expect(reply(page)).toContainText('2 policies')
    await expect(sendButton(page)).toBeFocused()
  })

  test('Switch to the other address moves it to the reply @a11y', async ({ page }) => {
    await mockApi(page, { status: 413 })
    await openTryIt(page)
    await send(page)
    await press(page, 'Switch to “A page at a time”')

    await expect(reply(page).getByRole('heading', { name: 'Send your first call' })).toBeVisible()
    await expect(reply(page)).toBeFocused()
  })

  test('after Clear, Try again asks for the key and calls nothing @a11y @regression', async ({ page }) => {
    const calls = await mockApi(page, busy)
    await openTryIt(page)
    await send(page)
    await expect(reply(page).getByRole('button', { name: 'Try again' })).toBeVisible()
    await clear(page)
    await press(page, 'Try again')

    await expect(keyField(page)).toBeFocused()
    expect(calls).toHaveLength(1)
  })

  test('after Clear, Send without the ETag asks for the key and calls nothing @a11y @regression', async ({ page }) => {
    const calls = await mockApi(page, { body: scannerBody(), headers: { etag: 'W/"one"' } }, { status: 304 })
    await openTryIt(page)
    await send(page)
    await page.getByRole('switch', { name: /Only if changed/ }).click()
    await sendButton(page).click()
    await expect(reply(page).getByRole('button', { name: 'Send without the ETag' })).toBeVisible()
    await clear(page)
    await press(page, 'Send without the ETag')

    await expect(keyField(page)).toBeFocused()
    expect(calls).toHaveLength(2)
  })
})
