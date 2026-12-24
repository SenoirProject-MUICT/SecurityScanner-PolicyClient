import { sendBlocked } from '../../../apps/client/src/pages/help/send-blocked'
import { expect, test } from '../support/fixtures'
import { keyField, mockApi, openTryIt, reply, sendButton } from '../support/try-it'

test.describe('Try it: only where a key is safe to send', () => {
  const blocked = (api: string, page = 'https://policy.example.com', secure = true) => sendBlocked(new URL(api), new URL(page), secure)

  test('https is allowed, and http only between a page and an API on this computer', () => {
    expect(blocked('https://policy.example.com/api/v1')).toBe(false)
    expect(blocked('https://api.example.com/api/v1')).toBe(false)
    for (const api of ['http://localhost:8000/api/v1', 'http://127.0.0.1/api/v1', 'http://[::1]:8000/api/v1']) {
      for (const page of ['http://localhost:5173', 'http://127.0.0.1:5273', 'http://[::1]:5173']) {
        expect(blocked(api, page), `${page} → ${api}`).toBe(false)
      }
    }
    for (const api of ['http://policy.example.com/api/v1', 'http://10.0.0.5:8000/api/v1', 'http://localhost.example.com/api/v1', 'http://127.0.0.1.example.com/api/v1']) {
      expect(blocked(api), api).toBe(true)
      expect(blocked(api, 'http://localhost:5173'), api).toBe(true)
    }
    expect(blocked('https://policy.example.com/api/v1', 'https://policy.example.com', false)).toBe(true)
  })

  // A build without its API address calls localhost: that is the visitor’s own computer, not the server.
  test('a public page may not send a key to an API on the visitor’s computer', () => {
    for (const api of ['http://localhost:8000/api/v1', 'https://localhost/api/v1', 'http://127.0.0.1/api/v1']) {
      expect(blocked(api, 'https://policy.example.com'), api).toBe(true)
    }
  })

  test('on a page that is not secure nothing can be sent @smoke', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'The stack is served from this computer, which browsers treat as secure.')
    await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false }))
    const calls = await mockApi(page)
    await openTryIt(page)

    await expect(reply(page).getByRole('alert')).toContainText('Try it is off on this server')
    await expect(reply(page).getByRole('link', { name: 'Read the guide' })).toHaveAttribute('href', '/help/api')
    await expect(keyField(page)).toBeDisabled()
    await expect(sendButton(page)).toBeDisabled()
    expect(calls).toHaveLength(0)
  })
})
