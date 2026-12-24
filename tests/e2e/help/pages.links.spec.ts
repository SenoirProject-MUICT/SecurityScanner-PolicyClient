import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { article, openArticle } from '../support/help-article'
import { guideHeading, helpHeader, robotsMeta } from '../support/help'

// Links between pages, addresses that do not exist, and a page that is slow or never arrives.

const SHAPES = 'Shapes that real pages use'
const HOSTILE = 'Text that only looks like code to run'
const pageLink = (page: Page, name: string) => page.getByRole('navigation', { name: 'Sample pages' }).getByRole('link', { name })
const loading = (page: Page) => page.getByRole('status').filter({ hasText: 'Loading the page' })
const failed = (page: Page) => page.getByRole('heading', { name: 'This page didn’t load' })

test.describe('Help site: addresses', () => {
  test('an unknown address says so, keeps the menu and leads to all pages @smoke', async ({ page }) => {
    await page.goto('/help/api/does-not-exist')
    await expect(page.getByRole('heading', { name: 'We couldn’t find that help page' })).toBeVisible()
    await expect(helpHeader(page).getByRole('navigation', { name: 'Topics' })).toBeVisible()
    await expect(robotsMeta(page)).toHaveAttribute('content', 'noindex')

    await page.getByRole('button', { name: 'See all help pages' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible()
    await expect(robotsMeta(page)).toHaveAttribute('content', 'noindex')
  })

  test('signed out, the contents page and the pages it links to ask the server for nothing @smoke', async ({ page }) => {
    const apiRequests: string[] = []
    await page.route(/\/api\/v1\//, (route) => {
      apiRequests.push(route.request().url())
      return route.abort()
    })
    await page.goto('/help')
    await page.getByRole('main').getByRole('link', { name: 'Get your policies in one call' }).click()
    await expect(guideHeading(page)).toBeVisible()
    await page.getByRole('navigation', { name: 'API pages' }).getByRole('link', { name: 'A page at a time' }).click()
    await expect(page).toHaveURL(/\/help\/api\/list$/)
    await expect(helpHeader(page).getByRole('link', { name: 'Sign in' })).toBeVisible()
    expect(apiRequests).toEqual([])
  })

  test('a malformed section in the address does not break the page', async ({ page }) => {
    await page.goto('/help/api#%E0%A4%A')
    await expect(guideHeading(page)).toBeVisible()
    await page.getByRole('navigation', { name: 'API pages' }).getByRole('link', { name: 'A page at a time' }).click()
    await expect(page).toHaveURL(/\/help\/api\/list$/)
    await expect(article(page).getByRole('heading', { level: 1 })).toBeVisible()
  })

  test.describe('in the test pages', () => {
    test.skip(({ mode }) => mode !== 'mock', 'The test pages are only built into the mock client.')

    test('a link to a file opens that page', async ({ page }) => {
      await openArticle(page, '/help/sample', 'Every element, one system')
      await article(page).getByRole('link', { name: 'another page' }).click()
      await expect(page).toHaveURL(/\/help\/sample\/safety$/)
      await expect(page.getByRole('heading', { level: 1, name: HOSTILE })).toBeVisible()
      await expect(page.getByRole('main')).toBeFocused()
    })

    test('a link to a heading in Thai hands it the keyboard @a11y', async ({ page }) => {
      await openArticle(page, '/help/sample/shapes', SHAPES)
      await article(page).getByRole('link', { name: 'a link to itself' }).click()
      await expect(article(page).getByRole('heading', { level: 2, name: 'หัวข้อภาษาไทย' })).toBeFocused()
    })

    test('a slow page shows its shape after 0.3 seconds, with the old page until then', async ({ page }) => {
      await page.clock.install()
      await openArticle(page, '/help/sample', 'Every element, one system')
      let arrive = () => {}
      const arrived = new Promise<void>((resolve) => { arrive = resolve })
      await page.route(/\.(js|mjs)(\?|$)/, async (route) => { await arrived; await route.continue() })
      await page.clock.pauseAt(Date.now() + 60_000)

      await pageLink(page, 'Shapes').click()
      // The 0.3 seconds are counted from here; the clock must not move before it.
      await expect(page.getByRole('main')).toHaveAttribute('data-loading', 'true')
      await page.clock.runFor(200)
      await expect(page.getByRole('heading', { level: 1, name: 'Every element, one system' })).toBeVisible()
      await expect(loading(page)).toHaveCount(0)

      await page.clock.runFor(200)
      await expect(loading(page)).toBeVisible()
      await expect(helpHeader(page)).toBeVisible()

      arrive()
      await page.clock.resume()
      await expect(page.getByRole('heading', { level: 1, name: SHAPES })).toBeVisible()
      await expect(loading(page)).toHaveCount(0)
    })

    test('the first loading skeleton is styled while the help chunk is still on its way', async ({ page }) => {
      // The app's first visit to /help lazy-loads help-shell; hold that chunk back and check the skeleton shown instead.
      let arrive = () => {}
      const arrived = new Promise<void>((resolve) => { arrive = resolve })
      await page.route(/help-shell/, async (route) => { await arrived; await route.continue() })

      // Not waiting for the load event: it waits for the held chunk.
      await page.goto('/help/sample', { waitUntil: 'commit' })
      const skeleton = loading(page)
      await expect(skeleton).toBeVisible()
      await expect(skeleton).toHaveCSS('display', 'grid')
      await expect(skeleton).toHaveCSS('padding-top', '44px')
      await expect(skeleton.locator('.h-9').first()).toHaveCSS('height', '36px')

      arrive()
      await expect(page.getByRole('heading', { level: 1, name: 'Every element, one system' })).toBeVisible()
    })

    for (const theme of ['light', 'dark'] as const) {
      test(`a page that does not arrive keeps the menu and can be tried again, ${theme} @mobile @a11y`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
        await openArticle(page, '/help/sample', 'Every element, one system')
        const scripts = /\.(js|mjs)(\?|$)/
        await page.route(scripts, (route) => route.abort())

        await pageLink(page, 'Shapes').click()
        await expect(failed(page)).toBeVisible()
        await expect(pageLink(page, 'Every element')).toBeVisible()
        expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])

        await page.unroute(scripts)
        await page.getByRole('button', { name: 'Try again' }).click()
        await expect(page.getByRole('heading', { level: 1, name: SHAPES })).toBeVisible()
      })
    }

    test('pointing at a link already fetches its page', async ({ page }) => {
      await openArticle(page, '/help/sample', 'Every element, one system')
      await page.waitForLoadState('networkidle')
      const fetched: string[] = []
      page.on('request', (request) => { if (request.resourceType() === 'script') fetched.push(request.url()) })

      await pageLink(page, 'Shapes').hover()

      await expect.poll(() => fetched.length).toBeGreaterThan(0)
    })
  })
})
