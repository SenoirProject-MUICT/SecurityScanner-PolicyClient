import { test as base, expect, type Page } from '@playwright/test'

export { expect }

/** "Now" for every visual test, so dates and "2 days ago" labels never change. */
export const NOW = new Date('2026-06-15T10:00:00Z')

export const themes = ['light', 'dark'] as const
export type Theme = (typeof themes)[number]

export const test = base.extend({
  page: async ({ page }, use) => {
    // Only the clock reading is frozen; timers still fire, so loading finishes normally.
    await page.clock.setFixedTime(NOW)
    // Some placeholders pick a random width.
    await page.addInitScript(() => {
      let seed = 42
      Math.random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646 }
    })
    // No animations or transitions from the first paint. Stopping them only at capture time is
    // too late: text that has been animated can be drawn a pixel off, depending on timing.
    await page.addInitScript(() => {
      const style = document.createElement('style')
      // The second rule works around Recharts 3: with reduced motion, a chart line keeps a dash
      // pattern measured before the last resize, which leaves a random gap in the line.
      style.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; } .recharts-line-curve { stroke-dasharray: none !important; }'
      // This can run before the document has a root element.
      if (document.documentElement) document.documentElement.append(style)
      else new MutationObserver((_, observer) => { observer.disconnect(); document.documentElement.append(style) }).observe(document, { childList: true })
    })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await use(page)
    expect(errors, 'uncaught errors on the page').toEqual([])
  },
})

/** Waits until loading placeholders are gone and fonts are ready. */
export async function settle(page: Page) {
  await expect(page.locator('[aria-label^="Loading"]:visible, .workspace-loading-screen:visible')).toHaveCount(0)
  await page.evaluate(async () => {
    await document.fonts.ready
    // Let layout and paint finish before anything is measured or captured.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}
