import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The settings pages are drawn by the mock client.')

const combinations = [
  { name: 'desktop light', width: 1440, height: 900, theme: 'light' as const },
  { name: 'desktop dark', width: 1440, height: 900, theme: 'dark' as const },
  { name: 'phone light', width: 390, height: 844, theme: 'light' as const },
  { name: 'phone dark', width: 390, height: 844, theme: 'dark' as const },
]

for (const view of combinations) {
  test(`scrolls to the bottom of GitHub App settings with the last item visible and normal padding at ${view.name} @regression`, async ({ page }) => {
    await page.setViewportSize({ width: view.width, height: view.height })
    await fakePlatformAdmin(page, { audit: { github: Array.from({ length: 5 }, (_, i) => ({
      id: i + 1, at: '2026-12-18T09:00:00Z', actorName: 'Alex Admin', summary: `Reviewed GitHub connection ${i + 1}.`, note: null,
    })) } })
    await openMockWorkspace(page, { path: '?settings=admin-github', theme: view.theme, shell: false })
    if (view.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
    const dialog = settingsDialog(page)
    const lastItem = dialog.getByRole('region', { name: 'Recent changes' }).getByRole('listitem').last()
    await expect(lastItem).toContainText('Reviewed GitHub connection 5.')
    await settleLayout(page)

    const scroll = dialog.locator('.so-content-viewport, .so-phone-viewport')
    await scroll.evaluate((area) => { area.scrollTop = area.scrollHeight })
    await expect.poll(() => scroll.evaluate((area) => Math.abs(area.clientHeight + area.scrollTop - area.scrollHeight))).toBeLessThanOrEqual(1)
    await expect(lastItem).toBeInViewport({ ratio: 1 })
    const bottomPadding = await lastItem.evaluate((row) => (
      row.closest('.so-content-inner')!.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
    ))
    expect(bottomPadding).toBeGreaterThanOrEqual(view.width < 768 ? 39 : 63)
  })
}
