import type { Page, Request } from '@playwright/test'

/**
 * Says what happened to a password change, for a test whose log is public. Call it before the form is
 * used; the returned function writes one line. It reads field values only to compare them, and the
 * line holds fixed screen texts, a status and a time, never a value.
 */
export function watchPasswordChange(page: Page, passwords: { current: string; next: string }) {
  let request: Request | undefined
  let started = 0
  let outcome = 'none'
  const isChange = (sent: Request) => sent.method() === 'POST' && new URL(sent.url()).pathname.endsWith('/auth/me/password')
  page.on('request', (sent) => {
    if (!isChange(sent)) return
    request = sent
    started = Date.now()
    outcome = 'pending'
  })
  page.on('response', (response) => {
    if (response.request() === request) outcome = `${response.status()} after=${Date.now() - started}ms`
  })
  page.on('requestfailed', (failed) => {
    // A status that already arrived says more than a body that was then cut off.
    if (failed === request && outcome === 'pending') outcome = `failed after=${Date.now() - started}ms`
  })

  return async () => {
    const texts = async (selector: string) => {
      const found = await page.locator(selector).allTextContents()
      return found.length ? found.map((text) => `"${text.trim()}"`).join(',') : 'none'
    }
    const expected = [passwords.current, passwords.next, passwords.next]
    const fields = await Promise.all(['#password-current', '#password-new', '#password-confirm'].map(async (selector, index) => {
      const [value] = await page.locator(selector).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
      if (value === undefined) return 'gone'
      return value === expected[index] ? 'ok' : value ? 'other' : 'empty'
    }))
    return `SAFE: password-change request=${outcome} fields=${fields.join(',')}`
      + ` errors=${await texts('[id^="password-"][id$="-error"].settings-field-error')}`
      // The alert's title only: its body can repeat what the server said.
      + ` alert=${await texts('#password-server-error strong')}`
      + ` button=${await texts('.settings-password-form button[type="submit"]')}`
      + ` toasts=${await texts('[data-sonner-toast] [data-title]')}`
  }
}
