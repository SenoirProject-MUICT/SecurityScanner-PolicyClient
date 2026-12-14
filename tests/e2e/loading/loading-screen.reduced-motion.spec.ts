import { expect, test } from '../support/fixtures'
import { inkOffset, openLoadingScreen } from '../support/loading'

test.skip(({ mode }) => mode !== 'mock', 'The loading screen holds a mocked request; these run against the mock client.')

test.describe('Loading screen reduced motion', () => {
  test('shows the complete static mark without drawing @a11y', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openLoadingScreen(page)
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)

    const mark = page.locator('.zentra-drawn')
    const ink = page.locator('.zentra-drawn-ink')
    await expect(ink).toBeVisible()

    await expect.poll(() => inkOffset(page)).toBe(0)
    await expect.poll(async () => Number(await mark.evaluate((element) => getComputedStyle(element).opacity))).toBe(1)

    const inkState = await ink.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        animationName: style.animationName,
        offset: parseFloat(style.strokeDashoffset),
        running: element.getAnimations().filter((animation) => animation.playState === 'running').map((animation) => (animation as CSSAnimation).animationName),
      }
    })
    expect(inkState.animationName).toBe('none')
    expect(inkState.offset).toBe(0)
    expect(inkState.running).toEqual([])

    const markAnimations = await mark.evaluate((element) => element.getAnimations().filter((animation) => animation.playState === 'running').map((animation) => (animation as CSSAnimation).animationName))
    expect(markAnimations).not.toContain('zentra-breathe')
    expect(markAnimations).not.toContain('zentra-write')
  })
})
