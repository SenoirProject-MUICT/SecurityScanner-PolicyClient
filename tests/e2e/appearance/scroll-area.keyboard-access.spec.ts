import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'

// A scroller with nothing focusable inside is unreachable by keyboard in Firefox and Safari (Chrome
// makes it focusable by itself). The ScrollArea must therefore take a Tab stop in exactly that case,
// show a focus ring, and scroll with the Page keys; with focusable content it must stay out of the way.
test.skip(({ mode }) => mode !== 'mock', 'The mock client draws these screens without an API.')

const regions = [
  { name: 'modal body', path: '/policies?new=1', selector: '[role="dialog"] [data-slot="scroll-area-viewport"]', shell: false },
  { name: 'main panel', path: '/policies', selector: '.app-panel-scroll', shell: true },
  { name: 'sidebar', path: '/policies', selector: '.app-sidebar-content', shell: true },
] as const

/** Empties the region of anything focusable and fills it with plain text taller than itself. */
async function makeTextOnly(page: Page, selector: string) {
  await page.locator(selector).evaluate((viewport) => {
    viewport.replaceChildren()
    const text = document.createElement('p')
    text.textContent = 'Plain text. '.repeat(600)
    viewport.append(text)
  })
}

async function tabTo(page: Page, selector: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press('Tab')
    if (await page.locator(selector).evaluate((el) => el === document.activeElement)) return true
  }
  return false
}

for (const region of regions) {
  test.describe(region.name, () => {
    test.use({ viewport: { width: 1440, height: 600 } })

    test('with no focusable child it is a Tab stop, shows a focus ring and scrolls with Page keys @a11y @regression', async ({ page }) => {
      await openMockWorkspace(page, { path: region.path, shell: region.shell })
      await settleLayout(page)
      await makeTextOnly(page, region.selector)
      const viewport = page.locator(region.selector)
      await expect(viewport).toHaveAttribute('tabindex', '0')
      expect(await tabTo(page, region.selector), 'Tab reaches the scroller').toBe(true)
      expect(await viewport.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
      const ring = await viewport.evaluate((el) => { const s = getComputedStyle(el); return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) } })
      expect(ring.style).not.toBe('none')
      expect(ring.width).toBeGreaterThanOrEqual(2)
      await page.keyboard.press('PageDown')
      await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      await page.keyboard.press('End')
      await expect.poll(() => viewport.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThanOrEqual(1)
    })

    test('with focusable content it adds no Tab stop @a11y @regression', async ({ page }) => {
      await openMockWorkspace(page, { path: region.path, shell: region.shell })
      await settleLayout(page)
      await expect(page.locator(region.selector)).not.toHaveAttribute('tabindex', /.*/)
    })
  })
}
