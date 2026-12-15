import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'The settings pages are drawn by the mock client.')

const combinations = [
  { name: 'desktop light', width: 1440, height: 900, theme: 'light' as const },
  { name: 'desktop dark', width: 1440, height: 900, theme: 'dark' as const },
  { name: 'phone light', width: 390, height: 844, theme: 'light' as const },
  { name: 'phone dark', width: 390, height: 844, theme: 'dark' as const },
]

for (const view of combinations) {
  test(`scrolls to the bottom of both settings pages with the last row fully visible and normal padding at ${view.name} @regression`, async ({ page }) => {
    await page.setViewportSize({ width: view.width, height: view.height })
    const { workspaceId } = await openMockWorkspace(page, { path: '/app-settings', theme: view.theme })
    if (view.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
    await settleLayout(page)

    async function expectBottom(route: string, lastRowText: string, expectedPadding: number) {
      await page.goto(`/${workspaceId}/${route}`)
      await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
      if (view.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
      await settleLayout(page)

      // The panel's own scroll area moves; the document stays still.
      await page.evaluate(() => { const area = document.querySelector<HTMLElement>('.app-panel-scroll')!; area.scrollTop = area.scrollHeight })
      await expect.poll(() => page.evaluate(() => {
        const area = document.querySelector<HTMLElement>('.app-panel-scroll')!
        return Math.abs(area.clientHeight + area.scrollTop - area.scrollHeight)
      })).toBeLessThanOrEqual(1)

      const metrics = await page.evaluate(() => {
        const settingsPage = document.querySelector<HTMLElement>('.settings-page')!
        const sections = settingsPage.querySelectorAll('.settings-section')
        const rows = sections[sections.length - 1].querySelectorAll<HTMLElement>('.settings-row')
        const lastRow = rows[rows.length - 1]
        const rowRect = lastRow.getBoundingClientRect()
        const pageRect = settingsPage.getBoundingClientRect()
        return {
          rowText: lastRow.textContent ?? '',
          rowTop: rowRect.top,
          rowBottom: rowRect.bottom,
          viewportBottom: window.innerHeight,
          bottomPadding: pageRect.bottom - rowRect.bottom,
          cssPaddingBottom: Number.parseFloat(getComputedStyle(settingsPage).paddingBottom),
          scrollable: (() => { const area = document.querySelector<HTMLElement>('.app-panel-scroll')!; return area.scrollHeight > area.clientHeight })(),
        }
      })

      expect(metrics.rowText).toContain(lastRowText)
      expect(metrics.rowTop).toBeGreaterThanOrEqual(0)
      // The panel is inset 8px from the viewport edge on desktop and fills it on a phone.
      expect(metrics.rowBottom).toBeLessThanOrEqual(metrics.viewportBottom - (view.width < 768 ? 0 : 8))
      expect(metrics.cssPaddingBottom).toBe(expectedPadding)
      expect(metrics.bottomPadding).toBeGreaterThanOrEqual(expectedPadding - 1)
      expect(metrics.bottomPadding).toBeLessThanOrEqual(expectedPadding + 1)
      return metrics
    }

    await expectBottom('app-settings', 'No release has been published yet.', view.width < 768 ? 40 : 48)
    await expectBottom('settings', 'Sign out', view.width < 768 ? 40 : 48)
  })
}
