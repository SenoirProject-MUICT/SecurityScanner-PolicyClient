import type { Page } from '@playwright/test'
import { mockUrl } from './env'

export const companyHttp = 'http://zentra.test'
export const companyHttps = 'https://zentra.test'

/** Serve the mock build under a real non-loopback browser origin without network DNS. */
export async function serveCompanyAddress(page: Page, origin: string) {
  await page.route(`${origin}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url())
    const response = await page.request.get(new URL(pathname + search, mockUrl).href)
    await route.fulfill({ response })
  })
}
