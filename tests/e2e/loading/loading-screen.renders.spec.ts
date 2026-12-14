import { expect, test } from '../support/fixtures'
import { canvasColour, openLoadingScreen } from '../support/loading'

test.skip(({ mode }) => mode !== 'mock', 'The loading screen holds a mocked request; these run against the mock client.')

async function markCentreDrift(page: import('@playwright/test').Page) {
  const viewport = page.viewportSize()
  const box = await page.locator('.zentra-drawn').boundingBox()
  if (!viewport || !box) return Infinity
  return Math.max(Math.abs(box.x + box.width / 2 - viewport.width / 2), Math.abs(box.y + box.height / 2 - viewport.height / 2))
}

test.describe('Loading screen', () => {
  test('shows the drawn Z centred on the plain page canvas @smoke @regression', async ({ page }) => {
    const status = await openLoadingScreen(page)
    await expect(status).toHaveAttribute('aria-label', 'Loading Zentra')

    const mark = page.locator('.zentra-drawn')
    await expect(mark).toBeVisible()
    await expect.poll(async () => Number(await mark.evaluate((element) => getComputedStyle(element).opacity))).toBeGreaterThan(0.9)

    const colour = await canvasColour(page)
    expect(colour.token).toBe('#f6f8f5')
    expect(colour.image).toBe('none')
    expect(colour.background).toBe(colour.expected)

    await expect.poll(() => markCentreDrift(page)).toBeLessThan(1.5)
    const box = await mark.boundingBox()
    expect(box?.width).toBe(72)
    expect(box?.height).toBe(62)
  })

  test('uses the dark canvas and ink tokens in dark mode @regression', async ({ page }) => {
    await openLoadingScreen(page, { theme: 'dark' })
    const colour = await canvasColour(page)
    expect(colour.token).toBe('#111')
    expect(colour.image).toBe('none')
    expect(colour.background).toBe(colour.expected)

    const ink = await page.locator('.zentra-drawn').evaluate((element) => {
      const token = getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim()
      const probe = document.createElement('div')
      probe.style.color = token
      document.body.append(probe)
      const expected = getComputedStyle(probe).color
      probe.remove()
      return { colour: getComputedStyle(element).color, expected }
    })
    expect(ink.colour).toBe(ink.expected)
  })

  test('keeps the mark centred on a phone @mobile @regression', async ({ page }) => {
    await openLoadingScreen(page)
    const mark = page.locator('.zentra-drawn')
    await expect(mark).toBeVisible()
    await expect.poll(() => markCentreDrift(page)).toBeLessThan(1.5)
  })
})
