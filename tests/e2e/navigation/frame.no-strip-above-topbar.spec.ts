import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'

// The panel frame around the page is position: fixed. Any transform on an ancestor of the main
// column turns that into a scroll-with-the-page box, which leaves a strip of page text visible
// above the sticky top bar. These tests hold the frame in place at the widths and themes we ship.
test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

const viewports = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
]

async function expectFrameCoversTheStrip(page: Page) {
  const state = await page.evaluate(() => {
    const column = document.querySelector<HTMLElement>('.app-main-column')
    if (!column) throw new Error('No main column')
    const bar = column.querySelector<HTMLElement>(':scope > .topbar')
    if (!bar) throw new Error('No top bar')
    const frame = getComputedStyle(column, '::after')
    // A transform, filter, perspective, paint containment or will-change on an ancestor makes a
    // fixed descendant scroll with it. Report the first one that would break the frame.
    const containingBlockers: string[] = []
    let element: HTMLElement | null = column
    while (element) {
      const style = getComputedStyle(element)
      const blockers = [
        style.transform !== 'none' && `transform: ${style.transform}`,
        style.filter !== 'none' && `filter: ${style.filter}`,
        style.perspective !== 'none' && `perspective: ${style.perspective}`,
        style.willChange.includes('transform') && `will-change: ${style.willChange}`,
        /paint|layout|strict|content/.test(style.contain) && `contain: ${style.contain}`,
      ].filter(Boolean)
      if (blockers.length) containingBlockers.push(`${element.tagName.toLowerCase()}.${String(element.className).split(' ')[0]} (${blockers.join(', ')})`)
      element = element.parentElement
    }
    return {
      scrollY: window.scrollY,
      barTop: bar.getBoundingClientRect().top,
      frame: { position: frame.position, zIndex: frame.zIndex, top: frame.top },
      containingBlockers,
    }
  })

  // Scrolled far enough that any page text above the bar would be cut off.
  expect(state.scrollY).toBeGreaterThan(200)
  // The bar stays inside the 8px inset panel: it sticks about 9px from the viewport top, not at 0.
  expect(state.barTop).toBeCloseTo(9, 0)
  expect(state.frame).toEqual({ position: 'fixed', zIndex: '25', top: '8px' })
  // Nothing above the column may turn that fixed frame into an absolutely positioned box.
  expect(state.containingBlockers).toEqual([])
}

test.describe('Panel frame above the top bar', () => {
  test('covers the strip while scrolling at desktop, tablet and sideways-phone sizes, in both themes and sidebar states @regression', async ({ page, team }) => {
    await team.createPolicy('admin', 'A policy so the dashboard scrolls')
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(page.getByText('Recently updated', { exact: true })).toBeVisible()

    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate((value) => localStorage.setItem('zentra-theme', value), theme)
        await page.reload()
        await expect(page.getByText('Recently updated', { exact: true })).toBeVisible()
        // The route's scale-in is still running for a moment; the resting frame is the real layout.
        await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.workspace-transition')!).transform)).toBe('none')
        await page.evaluate(() => window.scrollTo(0, 400))
        await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(200)

        // Toggle with the shortcut, not a click: clicking a sticky control may scroll the page
        // back to the top, which would hide the very strip under test.
        const sidebar = page.locator('[data-slot="sidebar"][data-state]')
        const before = await sidebar.getAttribute('data-state')
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b')
        await expect(sidebar).toHaveAttribute('data-state', before === 'expanded' ? 'collapsed' : 'expanded')
        await page.evaluate(() => window.scrollTo(0, 400))
        await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(200)
        await expectFrameCoversTheStrip(page)

        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b')
        await expect(sidebar).toHaveAttribute('data-state', before ?? 'expanded')
        await page.evaluate(() => window.scrollTo(0, 400))
        await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(200)
        await expectFrameCoversTheStrip(page)
      }
    }
  })
})
