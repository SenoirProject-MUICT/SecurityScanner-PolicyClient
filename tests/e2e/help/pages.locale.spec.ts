import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { article } from '../support/help-article'
import { switchLanguage } from '../support/help'
import { mockApi, reply, scannerBody, send } from '../support/try-it'

// The help pages follow the app language: English by default and Thai once Thai is active.
// Thai pages load only then, and any page without a Thai file falls back to its English one.

const THAI_HEADING = 'ดึงนโยบายทั้งหมดในครั้งเดียว'
const topics = (page: Page) => page.getByRole('navigation', { name: /^(Topics|หัวข้อ)$/ })
const pageMenu = (page: Page) => page.getByRole('navigation', { name: /^(API pages|หน้า API)$/ })
const editLink = (page: Page) => page.getByRole('link', { name: /^(Edit this page on GitHub|แก้ไขหน้านี้บน GitHub)$/ })

test.describe('Help site: Thai and English pages', () => {
  test.skip(({ mode }) => mode !== 'mock', 'The language switch is exposed by the mock client.')

  test('English help is unchanged and loads no Thai help content @smoke', async ({ page }) => {
    const thaiDownloads: string[] = []
    const reads: Promise<void>[] = []
    page.on('response', (response) => {
      if (!/\.(js|mjs)(\?|$)/.test(response.url())) return
      reads.push(response.text().then((body) => {
        if (body.includes(THAI_HEADING)) thaiDownloads.push(response.url())
      }).catch(() => {}))
    })

    await page.goto('/help/api')
    await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
    await expect(topics(page).getByRole('link')).toHaveText(['Scanner', 'API', 'Audit log', 'Channels', 'Sample'])
    await expect(pageMenu(page).getByRole('link')).toHaveText(['All policies', 'A page at a time', 'Try it'])
    await expect(editLink(page)).toHaveAttribute('href', /\/docs\/help\/api\/README\.md$/)

    await pageMenu(page).getByRole('link', { name: 'A page at a time' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Read policies a page at a time' })).toBeVisible()
    await Promise.all(reads)
    expect(thaiDownloads).toEqual([])
  })

  test('switching to Thai renders the Thai pages and menu, and back to English restores them @smoke', async ({ page }) => {
    await page.goto('/help/api')
    await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()

    await switchLanguage(page, 'th')

    await expect(page.locator('html')).toHaveAttribute('lang', 'th')
    await expect(page.getByRole('heading', { level: 1, name: THAI_HEADING })).toBeVisible()
    await expect(topics(page).getByRole('link')).toHaveText(['ตัวสแกน (Scanner)', 'API', 'บันทึกกิจกรรม', 'Channels', 'Sample'])
    await expect(pageMenu(page).getByRole('link')).toHaveText(['นโยบายทั้งหมด', 'ทีละหน้า', 'ลองใช้'])
    await expect(editLink(page)).toHaveAttribute('href', /\/docs\/help-th\/api\/README\.md$/)

    await pageMenu(page).getByRole('link', { name: 'ทีละหน้า' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'อ่านนโยบายทีละหน้า' })).toBeVisible()
    await expect(editLink(page)).toHaveAttribute('href', /\/docs\/help-th\/api\/list\.md$/)
    const steps = page.getByRole('navigation', { name: /^(Previous and next page|หน้าก่อนหน้าและถัดไป)$/ })
    await expect(steps.getByRole('link')).toHaveText(['นโยบายทั้งหมด', 'ลองใช้'])

    // Go back to a page first opened in English; it must still show its Thai copy.
    await steps.getByRole('link', { name: /^(?:Previous page|หน้าก่อนหน้า): นโยบายทั้งหมด$/ }).click()
    await expect(page.getByRole('heading', { level: 1, name: THAI_HEADING })).toBeVisible()
    await expect(editLink(page)).toHaveAttribute('href', /\/docs\/help-th\/api\/README\.md$/)

    await switchLanguage(page, 'en')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
    await expect(pageMenu(page).getByRole('link')).toHaveText(['All policies', 'A page at a time', 'Try it'])
    await expect(editLink(page)).toHaveAttribute('href', /\/docs\/help\/api\/README\.md$/)
  })

  test('a page with no Thai file falls back to English instead of a 404 @smoke', async ({ page }) => {
    await page.goto('/help/api')
    await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
    await switchLanguage(page, 'th')
    await expect(topics(page).getByRole('link', { name: 'Channels' })).toBeVisible()

    // docs/help/channels/README.md has no Thai copy yet.
    await topics(page).getByRole('link', { name: 'Channels' }).click()
    await expect(page).toHaveURL(/\/help\/channels$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Connect Slack and Discord channels' })).toBeVisible()
    await expect(editLink(page)).toHaveAttribute('href', /\/docs\/help\/channels\/README\.md$/)
    await expect(page.locator('html')).toHaveAttribute('lang', 'th')

    // The test pages exist in English only too.
    await topics(page).getByRole('link', { name: 'Sample' }).click()
    await expect(page).toHaveURL(/\/help\/sample$/)
    await expect(article(page).getByRole('heading', { level: 1, name: 'Every element, one system' })).toBeVisible()
    await expect(editLink(page)).toHaveAttribute('href', /\/tests\/e2e\/help\/fixtures\/sample\/README\.md$/)
  })

  test('a section link into a not-yet-loaded Thai page scrolls to its heading when it arrives', async ({ page }) => {
    await mockApi(page, { body: scannerBody() })
    await page.goto('/help/api')
    await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
    await pageMenu(page).getByRole('link', { name: 'Try it' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Try a real call' })).toBeVisible()
    await switchLanguage(page, 'th')
    await expect(page.getByRole('heading', { level: 1, name: 'ลองเรียกจริง' })).toBeVisible()
    await send(page)
    const link = reply(page).getByRole('link', { name: 'What each field means' })
    await expect(link).toHaveAttribute('href', '/help/api#สิ่งที่ได้กลับมา')

    // /help/api was loaded in English earlier; its Thai page chunk is still on its way.
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const requested = new Promise<void>((resolve) => { started = resolve })
    await page.route(/\.(js|mjs)(\?|$)/, async (route) => {
      started()
      await released
      await route.continue()
    })
    await link.click()
    await requested
    release()

    const heading = page.getByRole('heading', { level: 2, name: 'สิ่งที่ได้กลับมา' })
    await expect(heading).toBeInViewport()
    await expect(heading).toBeFocused()
  })

  test('a Thai page that fails to load shows the error and its retry action', async ({ page }) => {
    await page.goto('/help/api')
    await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
    await pageMenu(page).getByRole('link', { name: 'A page at a time' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Read policies a page at a time' })).toBeVisible()
    await switchLanguage(page, 'th')
    await expect(page.getByRole('heading', { level: 1, name: 'อ่านนโยบายทีละหน้า' })).toBeVisible()

    // /help/api already resolved in English; returning in Thai needs its Thai page chunk.
    await page.route(/\.(js|mjs)(\?|$)/, (route) => route.abort())
    await page.getByRole('navigation', { name: /^(Previous and next page|หน้าก่อนหน้าและถัดไป)$/ }).getByRole('link', { name: /^(?:Previous page|หน้าก่อนหน้า): นโยบายทั้งหมด$/ }).click()
    await expect(page).toHaveURL(/\/help\/api$/)
    await expect(page.getByRole('heading', { name: 'This page didn’t load' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('a Thai help page fits a 390 phone in light and dark @mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/help/api')
      await expect(page.getByRole('heading', { level: 1, name: 'Get your policies in one call' })).toBeVisible()
      await switchLanguage(page, 'th')
      await expect(page.getByRole('heading', { level: 1, name: THAI_HEADING })).toBeVisible()
      expect(await horizontalOverflow(page), theme).toBeLessThanOrEqual(0)
    }
  })
})
