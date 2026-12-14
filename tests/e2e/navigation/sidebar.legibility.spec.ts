import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink, sidebarNav } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

/** WCAG contrast of an element's text against the first solid background behind it. */
function contrast(locator: Locator) {
  return locator.evaluate((element) => {
    // A canvas turns any CSS colour, oklch included, into sRGB bytes.
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (color: string) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data] }
    const luminance = (color: number[]) => {
      const [r, g, b] = color.slice(0, 3).map((value) => value / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    let background = [255, 255, 255, 255]
    for (let node: Element | null = element; node; node = node.parentElement) {
      const color = rgba(getComputedStyle(node).backgroundColor)
      if (color[3] === 255) { background = color; break }
    }
    const [light, dark] = [luminance(rgba(getComputedStyle(element).color)), luminance(background)].sort((a, b) => b - a)
    return (light + 0.05) / (dark + 0.05)
  })
}

test.describe('Sidebar legibility', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`text meets 4.5:1 contrast in the ${theme} theme @a11y @regression`, async ({ page }) => {
      await openMockWorkspace(page, { theme })
      await expect(page.locator('html')).toHaveClass(new RegExp(theme))
      const samples = {
        item: navLink(page, 'Code review'),
        current: navLink(page, 'Overview'),
        groupHeading: sidebarNav(page).getByText('GitHub', { exact: true }),
        workspace: page.getByRole('button', { name: /^Workspace menu/ }),
        profile: page.getByRole('button', { name: /^Account menu/ }),
      }
      for (const [name, locator] of Object.entries(samples)) {
        await expect(locator).toBeVisible()
        expect(await contrast(locator), name).toBeGreaterThanOrEqual(4.5)
      }
    })
  }

  test('sets destinations in regular weight, with only the current one medium @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(navLink(page, 'Code review')).toHaveCSS('font-size', '14px')
    await expect(navLink(page, 'Code review')).toHaveCSS('font-weight', '400')
    await expect(navLink(page, 'Overview')).toHaveCSS('font-weight', '500')
  })

  test('keeps the GitHub destination on screen on a short laptop window @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 })
    await openMockWorkspace(page)
    await expect(navLink(page, 'Code review')).toBeInViewport({ ratio: 1 })
  })
})
