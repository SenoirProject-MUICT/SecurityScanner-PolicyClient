import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openPull } from '../support/mock-pull'
import { settleLayout } from '../support/settings'

// The shell is a fixed viewport-height frame: the sidebar stays pinned, the document never scrolls,
// and only the panel's own scroll area moves. Seen on long pages (Overview) as the account row
// floating mid-page and content running out of the panel onto the grey frame.
test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

const views = [
  { name: 'desktop light', width: 1440, height: 900, theme: 'light' as const },
  { name: 'desktop dark', width: 1440, height: 900, theme: 'dark' as const },
  { name: 'phone light', width: 390, height: 844, theme: 'light' as const },
  { name: 'phone dark', width: 390, height: 844, theme: 'dark' as const },
]

/** Scrolls the panel's scroll area (not the window) to its end. */
async function scrollPanelToBottom(page: Page) {
  // The page's enter animation scales the shell for a moment; measure the resting layout.
  await settleLayout(page)
  await page.evaluate(() => {
    const area = document.querySelector<HTMLElement>('.app-panel-scroll')
    if (area) area.scrollTop = area.scrollHeight
    window.scrollTo(0, document.documentElement.scrollHeight)
  })
}

async function expectPinnedShell(page: Page, phone: boolean, label: string, mustOverflow: boolean) {
  await scrollPanelToBottom(page)
  const state = await page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect()
    const area = document.querySelector<HTMLElement>('.app-panel-scroll')
    const scroller = document.scrollingElement!
    return {
      innerHeight: window.innerHeight,
      docScrollHeight: scroller.scrollHeight,
      docScrollY: window.scrollY,
      panelBottom: rect('.app-panel')?.bottom,
      areaOverflows: area ? area.scrollHeight > area.clientHeight : null,
      // The account row lives in the desktop sidebar or, on a phone, in the closed drawer.
      accountBottom: rect('[data-slot="sidebar-container"] .app-sidebar-footer')?.bottom,
      mainBottom: rect('main.main-content')?.bottom,
    }
  })
  if (mustOverflow) expect(state.areaOverflows, `${label}: the page is long enough to scroll inside the panel`).toBe(true)
  expect(state.docScrollHeight, `${label}: the document must not scroll`).toBeLessThanOrEqual(state.innerHeight)
  expect(state.docScrollY).toBe(0)
  // Nothing sits outside the panel: the panel ends at the viewport edge (8px frame inset on desktop).
  expect(state.panelBottom, `${label}: panel bottom`).toBeCloseTo(state.innerHeight - (phone ? 0 : 8), 0)
  expect(state.mainBottom!).toBeLessThanOrEqual(state.panelBottom! + 1)
  if (!phone) expect(state.accountBottom!).toBeLessThanOrEqual(state.innerHeight)
  if (!phone) expect(state.accountBottom!).toBeGreaterThan(state.innerHeight - 60)
}

for (const view of views) {
  test.describe(view.name, () => {
    test.use({ viewport: { width: view.width, height: view.height } })
    const phone = view.width < 768

    test(`Overview, Policies and Workspace settings keep the sidebar pinned @regression`, async ({ page, team }) => {
      for (let index = 1; index <= 14; index += 1) await team.createPolicy('admin', `Policy number ${index} for a long list`)
      await team.as('admin')
      await page.evaluate((theme) => localStorage.setItem('zentra-theme', theme), view.theme)
      for (const [path, ready] of [
        ['', 'Recently updated'],
        ['/policies', 'Policy number 14 for a long list'],
        ['/workspace-management', 'Workspace settings'],
      ] as const) {
        await page.goto(`/${team.workspaceId}${path}`)
        await expect(page.getByText(ready, { exact: false }).first()).toBeVisible()
        if (view.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
        await expectPinnedShell(page, phone, path || 'overview', path === '')
      }
    })

    test(`Pull request keeps the sidebar pinned @regression`, async ({ page, team }) => {
      await team.as('admin')
      await page.evaluate((theme) => localStorage.setItem('zentra-theme', theme), view.theme)
      await openPull(page, team.workspaceId)
      if (view.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
      await scrollPanelToBottom(page)
      const state = await page.evaluate(() => ({ h: window.innerHeight, doc: document.scrollingElement!.scrollHeight, bottom: document.querySelector('.app-panel')?.getBoundingClientRect().bottom }))
      expect(state.doc).toBeLessThanOrEqual(state.h)
      expect(state.bottom).toBeCloseTo(state.h - (phone ? 0 : 8), 0)
    })

    test('the sidebar is darker than the panel @regression', async ({ page, team }) => {
      await team.as('admin')
      await page.evaluate((theme) => localStorage.setItem('zentra-theme', theme), view.theme)
      await page.goto(`/${team.workspaceId}`)
      await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
      if (view.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
      await settleLayout(page)
      const luminance = (selector: string) => page.evaluate((target) => {
        const probe = document.createElement('canvas'); probe.width = probe.height = 1
        const context = probe.getContext('2d')!
        context.fillStyle = getComputedStyle(document.querySelector(target)!).backgroundColor
        context.fillRect(0, 0, 1, 1)
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data).map((value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }, selector)
      const target = phone ? '.app-panel' : '[data-slot="sidebar-inner"]'
      const sidebar = phone ? await luminance('.app-workspace-layout') : await luminance(target)
      const panel = await luminance('.app-panel')
      expect(sidebar).toBeLessThan(panel)
      // "Darker" has to be a real step, not rounding: 0.003 of relative luminance in dark mode, more in light.
      expect(panel - sidebar).toBeGreaterThan(view.theme === 'light' ? 0.04 : 0.003)
    })
  })
}
