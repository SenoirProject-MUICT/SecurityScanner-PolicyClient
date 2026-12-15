import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'

// Every scrolling region uses the shadcn ScrollArea: one thin, inset thumb instead of the browser's
// scrollbar flush against a border or rounded corner. The Create a policy modal is the reference.
test.skip(({ mode }) => mode !== 'mock', 'The mock client draws the modal without an API.')

const themes = ['light', 'dark'] as const
const BODY = '[role="dialog"] [data-slot="scroll-area-viewport"]'

async function openCreateModal(page: Page, theme: (typeof themes)[number], height = 520) {
  await page.setViewportSize({ width: 1440, height })
  await openMockWorkspace(page, { path: '/policies?new=1', theme, shell: false })
  const dialog = page.getByRole('dialog', { name: 'Create a policy' })
  await expect(dialog).toBeVisible()
  await expect(page.locator(BODY)).toBeVisible()
  // The modal pops in with a short scale; measure it at rest.
  await settleLayout(page)
  return dialog
}

for (const theme of themes) {
  test.describe(`${theme} theme`, () => {
    test('modal body scrolls inside while header and footer stay fixed @regression', async ({ page }) => {
      const dialog = await openCreateModal(page, theme)
      const rects = () => page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON()
        return { header: box('.policy-dialog-header'), footer: box('.policy-dialog [data-slot="dialog-footer"], .policy-dialog-footer') }
      })
      const before = await rects()
      const body = page.locator(BODY)
      expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight), 'the body overflows at this height').toBeGreaterThan(40)
      await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
      expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      const after = await rects()
      expect(after.header.top).toBe(before.header.top)
      expect(after.footer.top).toBe(before.footer.top)
      await expect(dialog.getByRole('button', { name: /^Create|Publish|Save/ }).first()).toBeVisible()
    })

    test('scrollbar thumb is inset from the modal border and corner and keeps a 3:1 contrast', async ({ page }) => {
      await openCreateModal(page, theme)
      const body = page.locator(BODY)
      await body.hover()
      await body.evaluate((el) => { el.scrollTop = 40 })
      const thumb = page.locator('[role="dialog"] [data-slot="scroll-area-thumb"]')
      await expect(thumb).toBeVisible()
      const m = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]')!.getBoundingClientRect()
        const thumbEl = document.querySelector('[role="dialog"] [data-slot="scroll-area-thumb"]') as HTMLElement
        const t = thumbEl.getBoundingClientRect()
        // Resolve any CSS colour (oklch, color-mix, var) to sRGB through a canvas.
        const toRgb = (css: string) => {
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
          ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1)
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
          return { r, g, b, a: a / 255 }
        }
        const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
          const f = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
        }
        // The track is transparent, so the thumb sits on the first opaque surface behind it.
        let surface = { r: 255, g: 255, b: 255, a: 1 }
        for (let el: Element | null = thumbEl.parentElement; el; el = el.parentElement) {
          const c = toRgb(getComputedStyle(el).backgroundColor)
          if (c.a === 1) { surface = c; break }
        }
        const thumbColor = toRgb(getComputedStyle(thumbEl).backgroundColor)
        const [hi, lo] = [lum(thumbColor), lum(surface)].sort((a, b) => b - a)
        return {
          right: dialog.right - t.right, bottom: dialog.bottom - t.bottom, top: t.top - dialog.top, width: t.width,
          radius: parseFloat(getComputedStyle(document.querySelector('[role="dialog"]')!).borderTopRightRadius),
          thumbAlpha: thumbColor.a, ratio: (hi + 0.05) / (lo + 0.05),
        }
      })
      expect(m.right, 'gap between thumb and the modal edge').toBeGreaterThanOrEqual(4)
      expect(m.top, 'thumb starts below the header, clear of the rounded corner').toBeGreaterThan(m.radius)
      expect(m.bottom, 'thumb stops above the bottom corner').toBeGreaterThan(m.radius / 2)
      expect(m.width, 'a thin thumb').toBeLessThanOrEqual(8)
      expect(m.thumbAlpha).toBe(1)
      expect(m.ratio, 'thumb against what is behind it').toBeGreaterThanOrEqual(3)
    })

    test('keyboard Page keys scroll the modal body', async ({ page }) => {
      await openCreateModal(page, theme)
      const body = page.locator(BODY)
      // Click empty body space (the field group padding), not a control, so the scroller has focus.
      await body.evaluate((el) => { el.scrollTop = 0 })
      const box = (await body.boundingBox())!
      await page.mouse.click(box.x + box.width - 6, box.y + 40)
      await page.keyboard.press('PageDown')
      await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    })

    test('a very long policy name stays inside the modal body', async ({ page }) => {
      const dialog = await openCreateModal(page, theme)
      await dialog.getByLabel('Policy name').fill('A'.repeat(80))
      const fit = await page.evaluate((selector) => {
        const viewport = document.querySelector<HTMLElement>(selector)!
        const tables = [...viewport.querySelectorAll('*')].filter((el) => getComputedStyle(el).display.startsWith('table')).length
        return { overflowX: viewport.scrollWidth - viewport.clientWidth, tables }
      }, BODY)
      expect(fit.overflowX).toBeLessThanOrEqual(0)
      expect(fit.tables, 'the wrapper must not add display:table').toBe(0)
    })
  })
}

test('the panel, the sidebar and a textarea share the ScrollArea look @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openMockWorkspace(page, { path: '/policies?new=1', shell: false })
  await expect(page.getByRole('dialog', { name: 'Create a policy' })).toBeVisible()
  const slots = await page.evaluate(() => ({
    panel: document.querySelector('.app-panel-scroll')?.getAttribute('data-slot'),
    tabindex: document.querySelector('.app-panel-scroll')?.getAttribute('tabindex'),
    sidebar: document.querySelector('.app-sidebar-content')?.getAttribute('data-slot'),
    textarea: (() => { const s = getComputedStyle(document.querySelector('textarea')!); return { width: s.scrollbarWidth, color: s.scrollbarColor } })(),
  }))
  expect(slots.tabindex, 'the scroller adds no Tab stop in front of the page').toBeNull()
  expect(slots.panel).toBe('scroll-area-viewport')
  expect(slots.sidebar).toBe('scroll-area-viewport')
  expect(slots.textarea.width).toBe('thin')
  expect(slots.textarea.color).not.toBe('auto')
})

for (const width of [1440, 390]) {
  test(`at ${width}: the panel clips wider content and cannot scroll sideways @regression`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await openMockWorkspace(page, { path: '/policies' })
    const panel = page.locator('.app-panel-scroll')
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth), 'real content fits the panel').toBeLessThanOrEqual(0)
    expect(await panel.evaluate((el) => getComputedStyle(el).overflowX)).toBe('hidden')
    await panel.evaluate((el) => { const wide = document.createElement('div'); wide.style.cssText = 'width:2000px;height:10px'; el.appendChild(wide) })
    await page.mouse.move(width / 2 + 40, 400)
    await page.mouse.wheel(500, 0)
    await page.waitForTimeout(150)
    expect(await panel.evaluate((el) => el.scrollLeft), 'the panel must not scroll sideways').toBe(0)
  })
}

test('the sidebar, open and collapsed to icons, cannot scroll sideways @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 })
  await openMockWorkspace(page, { path: '/policies' })
  const sidebar = page.locator('.app-sidebar-content')
  for (const state of ['open', 'collapsed']) {
    if (state === 'collapsed') { await page.getByRole('button', { name: 'Toggle sidebar' }).click(); await settleLayout(page) }
    expect(await sidebar.evaluate((el) => getComputedStyle(el).overflowX), state).toBe('hidden')
    await sidebar.evaluate((el) => { const wide = document.createElement('div'); wide.style.cssText = 'width:600px;height:10px'; el.appendChild(wide) })
    await sidebar.hover()
    await page.mouse.wheel(300, 0)
    await page.waitForTimeout(150)
    expect(await sidebar.evaluate((el) => el.scrollLeft), `${state} sidebar must not scroll sideways`).toBe(0)
    await sidebar.evaluate((el) => el.lastElementChild!.remove())
  }
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 640 } })
  test('the modal body still scrolls natively with header fixed @mobile', async ({ page }) => {
    await openMockWorkspace(page, { path: '/policies?new=1', shell: false })
    await expect(page.getByRole('dialog', { name: 'Create a policy' })).toBeVisible()
    const body = page.locator(BODY)
    const headerTop = await page.locator('.policy-dialog-header').evaluate((el) => el.getBoundingClientRect().top)
    expect(await body.evaluate((el) => getComputedStyle(el).overflowY)).toMatch(/auto|scroll/)
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
    expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await page.locator('.policy-dialog-header').evaluate((el) => el.getBoundingClientRect().top)).toBe(headerTop)
  })
})
