import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('policy switch accessibility', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const theme of ['light', 'dark'] as const) {
    test(`switch has accessible name, keyboard focus ring, and toggles with Space in ${theme} @a11y @regression`, async ({ team }) => {
      await team.setReview(false)
      await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
      const page = await team.as('admin')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await openPolicies(page, team)

      const sw = page.getByRole('switch', { name: 'On or off: Keep secrets out of code' })
      await expect(sw).toBeVisible()
      await expect(sw).toHaveAttribute('aria-checked', 'true')
      await sw.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(sw).toBeFocused()
      expect(await sw.evaluate((el) => {
        const s = getComputedStyle(el)
        return s.outlineStyle !== 'none' || s.boxShadow !== 'none'
      })).toBe(true)

      const urlBefore = page.url()
      await page.keyboard.press('Space')
      await expect(sw).toHaveAttribute('aria-checked', 'false')
      await expect(page).toHaveURL(urlBefore)

      const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
      expect(isDark).toBe(theme === 'dark')
    })
  }
})
