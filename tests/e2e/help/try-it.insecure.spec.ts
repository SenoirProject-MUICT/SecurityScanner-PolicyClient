import { sendBlocked } from '../../../apps/client/src/pages/help/send-blocked'
import { expect, test } from '../support/fixtures'
import { keyField, mockApi, openTryIt, reply, sendButton } from '../support/try-it'

test.describe('Try it: only where a key is safe to send', () => {
  test('https is allowed, and http only to this computer', () => {
    const blocked = (url: string, secure = true) => sendBlocked(new URL(url), secure)
    for (const url of ['https://policy.example.com/api/v1', 'http://localhost:8000/api/v1', 'http://127.0.0.1/api/v1', 'http://[::1]:8000/api/v1']) {
      expect(blocked(url), url).toBe(false)
    }
    for (const url of ['http://policy.example.com/api/v1', 'http://10.0.0.5:8000/api/v1', 'http://localhost.example.com/api/v1', 'http://127.0.0.1.example.com/api/v1']) {
      expect(blocked(url), url).toBe(true)
    }
    expect(blocked('https://policy.example.com/api/v1', false)).toBe(true)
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
