import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

test.describe('policy preview accessibility', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const theme of ['light', 'dark'] as const) {
    test(`sheet announces policy and position, shows focus rings, and returns focus in ${theme} @a11y @regression`, async ({ team }) => {
      await team.setReview(false)
      const id = await team.createPolicy('admin', 'Access reviews every quarter', 'publish')
      const page = await team.as('admin')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await setMockPolicy(page, id, { description: 'Review access every quarter.' })
      await openPolicies(page, team)

      const row = page.getByRole('link', { name: 'Access reviews every quarter', exact: true })
      await row.focus()
      await page.keyboard.press('Space')

      const dialog = page.getByRole('dialog', { name: 'Preview' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('status').filter({ hasText: 'Preview: Access reviews every quarter, 1 of 1' })).toBeAttached()

      const closeBtn = dialog.getByRole('button', { name: 'Close preview' })
      await expect(closeBtn).toHaveAttribute('title', 'Close')
      await closeBtn.focus()
      expect(await closeBtn.evaluate((el) => {
        const s = getComputedStyle(el)
        return s.outlineStyle !== 'none' || s.boxShadow !== 'none'
      })).toBe(true)

      await expect(dialog.getByRole('button', { name: 'Previous policy' })).toHaveAttribute('title', 'Previous policy')
      await expect(dialog.getByRole('button', { name: 'Next policy' })).toHaveAttribute('title', 'Next policy')

      const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
      expect(isDark).toBe(theme === 'dark')

      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(row).toBeFocused()
    })
  }
})
