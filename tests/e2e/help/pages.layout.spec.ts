import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'

// The real pages in docs/help, as built. A new page belongs in this list.

const PAGES = [
  ['/help', 'Help'],
  ['/help/api', 'Get your policies in one call'],
  ['/help/api/list', 'Read policies a page at a time'],
  ['/help/scanner', 'Add the scanner to your repository'],
] as const

async function check(page: Page, path: string, title: string, theme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
}

for (const [path, title] of PAGES) {
  for (const theme of ['light', 'dark'] as const) {
    test(`${path} passes axe in ${theme} @a11y`, async ({ page }) => {
      await check(page, path, title, theme)
    })

    test(`${path} passes axe and fits a 390 phone in ${theme} @mobile @a11y`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await check(page, path, title, theme)
    })
  }
}
