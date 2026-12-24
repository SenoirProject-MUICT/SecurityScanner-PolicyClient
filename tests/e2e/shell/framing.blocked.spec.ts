import { createServer } from 'node:http'
import { mockUrl } from '../support/env'
import { expect, test } from '../support/fixtures'

test.describe('Zentra cannot be shown inside another website', () => {
  test('the app pages send the framing headers @smoke', async ({ request }) => {
    for (const path of ['/', '/help/api/try']) {
      const headers = (await request.get(path)).headers()
      expect(headers['content-security-policy']).toBe("frame-ancestors 'none'")
      expect(headers['x-frame-options']).toBe('DENY')
    }
  })

  test('an iframe of Zentra on another website stays empty @smoke', async ({ page }) => {
    // The other website is a real local server, not page.route: a route-fulfilled page has no network address,
    // so Chrome blocks its local frame as private-network access before the headers are ever checked.
    const other = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end(`<!doctype html><title>other</title><iframe id="app" src="${mockUrl}/help/api/try" onload="document.body.dataset.loaded = '1'"></iframe>`)
    })
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = other.address() as { port: number }
      await page.goto(`http://127.0.0.1:${port}/`)
      // Wait until the framed page has finished loading, so an empty frame is not just an early check.
      await expect(page.locator('body')).toHaveAttribute('data-loaded', '1')

      // The browser refuses the framed page: the frame ends on its error page, not on Zentra's address.
      const framed = await page.locator('#app').elementHandle().then((handle) => handle?.contentFrame())
      await expect.poll(() => framed?.url()).toMatch(/^chrome-error:/)
      await expect(page.frameLocator('#app').locator('#root *')).toHaveCount(0)
    } finally {
      await new Promise((resolve) => other.close(resolve))
    }
  })
})
