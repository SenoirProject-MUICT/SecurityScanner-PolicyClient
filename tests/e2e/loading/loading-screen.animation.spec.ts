import { expect, test } from '../support/fixtures'
import { inkOffset, openLoadingScreen } from '../support/loading'

test.skip(({ mode }) => mode !== 'mock', 'The loading screen holds a mocked request; these run against the mock client.')

test.describe('Loading screen animation', () => {
  test('draws the Z stroke over time when motion is allowed @regression', async ({ page }) => {
    await openLoadingScreen(page)
    const ink = page.locator('.zentra-drawn-ink')
    await expect(ink).toBeVisible()

    // Start from the middle of the write phase, so a slow first paint cannot race the 760ms draw.
    const animation = await ink.evaluate((element) => {
      const write = element.getAnimations()[0] as CSSAnimation | undefined
      if (!write) return null
      write.currentTime = 380
      write.play()
      return { name: write.animationName, duration: write.effect?.getTiming().duration }
    })
    expect(animation?.name).toBe('zentra-write')
    expect(animation?.duration).toBe(760)

    const first = await inkOffset(page)
    await page.waitForTimeout(150)
    const second = await inkOffset(page)
    expect(first).toBeGreaterThan(0)
    expect(second).toBeLessThan(first)

    await expect.poll(() => inkOffset(page), { timeout: 4000 }).toBe(0)
  })
})
