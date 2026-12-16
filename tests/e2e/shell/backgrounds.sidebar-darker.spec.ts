import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMockWorkspaces } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

const luminance = (css: string) => {
  const [r, g, b] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((value) => {
    const channel = Number(value) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const background = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor)

for (const theme of ['light', 'dark'] as const) {
  test(`the sidebar is darker than the app panel, and All workspaces matches the dashboard in ${theme} @regression`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMockWorkspace(page, { theme })
    const sidebar = await background(page, '[data-slot="sidebar-inner"]')
    const panel = await background(page, '.app-panel')
    expect(luminance(sidebar)).toBeLessThan(luminance(panel))
    expect(sidebar).toBe(theme === 'light' ? 'rgb(237, 241, 236)' : 'rgb(14, 14, 14)')

    await page.goto('/')
    await expect(page.locator('.wsl-sidebar')).toBeVisible()
    expect(await background(page, '.wsl-sidebar')).toBe(sidebar)
    expect(await background(page, '.wsl-inset')).toBe(panel)
  })
}

test('the All workspaces sidebar ends with the profile @smoke @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }])
  await page.goto('/')
  const sidebar = (await page.locator('.wsl-sidebar').boundingBox())!
  const profile = (await page.getByRole('button', { name: /^Account menu/ }).boundingBox())!
  const nav = (await page.getByRole('navigation', { name: 'Sections' }).boundingBox())!
  expect(profile.y).toBeGreaterThan(nav.y + nav.height)
  expect(sidebar.y + sidebar.height - (profile.y + profile.height)).toBeLessThan(24)
})
