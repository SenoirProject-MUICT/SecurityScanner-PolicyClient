import { expect, test } from '../support/fixtures'
import { settleLayout } from '../support/settings'

// The panel is a real box with its own scroll area, so the top bar can never scroll away and no page
// text can show above it. (Replaces the old check of the fixed outline that faked the panel.)
test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

const viewports = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
]

test.describe('Top bar inside the panel', () => {
  test('stays at the top of the panel while the page scrolls, in both themes and sidebar states @regression', async ({ page, team }) => {
    await team.createPolicy('admin', 'A policy so the dashboard scrolls')
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()

    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate((value) => localStorage.setItem('zentra-theme', value), theme)
        await page.reload()
        await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()
        await settleLayout(page)
        const sidebar = page.locator('[data-slot="sidebar"][data-state]')
        const before = await sidebar.getAttribute('data-state')
        for (const toggled of [true, false]) {
          if (toggled) {
            await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b')
            await expect(sidebar).toHaveAttribute('data-state', before === 'expanded' ? 'collapsed' : 'expanded')
          } else {
            await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b')
            await expect(sidebar).toHaveAttribute('data-state', before ?? 'expanded')
          }
          await settleLayout(page)
          const state = await page.evaluate(() => {
            const area = document.querySelector<HTMLElement>('.app-panel-scroll')!
            area.scrollTop = 400
            const panel = document.querySelector('.app-panel')!.getBoundingClientRect()
            const bar = document.querySelector('.app-panel > .topbar')!.getBoundingClientRect()
            return { scrollTop: area.scrollTop, panelTop: panel.top, barTop: bar.top, documentScrollable: document.scrollingElement!.scrollHeight > window.innerHeight }
          })
          expect(state.scrollTop).toBeGreaterThan(200)
          // The bar sits flush with the top of the panel, inside its 1px border.
          expect(state.barTop).toBeCloseTo(state.panelTop + 1, 0)
          expect(state.documentScrollable).toBe(false)
        }
      }
    }
  })
})
