import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { guideHeading, helpHeader } from '../support/help'

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }))

async function checkBothThemes(page: Page) {
  for (const theme of ['light', 'dark'] as const) {
    // Loaded in the theme, not switched: under reduced motion the app's 0.01ms transitions make each
    // level of nested text change colour a frame after its parent, which a scan can catch midway.
    await page.emulateMedia({ colorScheme: theme })
    await page.reload()
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await violations(page), `axe, ${theme}`).toEqual([])
  }
}

test.describe('Help site: layout and access', () => {
  test('the guide and the not-found page pass axe in both themes @a11y', async ({ page }) => {
    await page.goto('/help/api')
    await expect(guideHeading(page)).toBeVisible()
    await checkBothThemes(page)

    await page.goto('/help/nothing')
    await checkBothThemes(page)
  })

  test('the first Tab stop skips to the content, then the header in reading order @a11y', async ({ page }) => {
    await page.goto('/help/api')
    await expect(guideHeading(page)).toBeVisible()
    const skip = page.getByRole('link', { name: 'Skip to content' })

    await page.keyboard.press('Tab')
    await expect(skip).toBeFocused()
    await expect(skip).toBeInViewport()
    await page.keyboard.press('Tab')
    await expect(helpHeader(page).getByRole('link', { name: 'Zentra Help' })).toBeFocused()
    for (const topic of await helpHeader(page).getByRole('navigation', { name: 'Topics' }).getByRole('link').all()) {
      await page.keyboard.press('Tab')
      await expect(topic).toBeFocused()
    }
    await page.keyboard.press('Tab')
    await expect(helpHeader(page).getByRole('button', { name: /theme/i })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(helpHeader(page).getByRole('link', { name: 'Sign in' })).toBeFocused()

    await skip.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('main')).toBeFocused()
  })

  test('the theme button switches and saves the choice the app uses', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('/help/api')
    await helpHeader(page).getByRole('button', { name: 'Theme: switch to dark' }).click()

    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    expect(await page.evaluate(() => localStorage.getItem('zentra-theme'))).toBe('dark')
    await expect(helpHeader(page).getByRole('button', { name: 'Theme: switch to light' })).toBeVisible()
  })

  test('at 390 wide the page does not scroll sideways and the header controls are easy to tap @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/help/api')
    await expect(guideHeading(page)).toBeVisible()

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const control of [
      helpHeader(page).getByRole('button', { name: /theme/i }),
      helpHeader(page).getByRole('link', { name: 'Sign in' }),
      page.getByRole('button', { name: 'Copy the address' }),
    ]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await checkBothThemes(page)
  })
})
