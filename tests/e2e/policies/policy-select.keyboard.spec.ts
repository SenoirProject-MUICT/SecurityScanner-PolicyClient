import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'

const selectButton = (page: Page) => page.getByRole('button', { name: 'Select', exact: true })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })
const rowCheckbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })

test.describe('select policies keyboard and accessibility', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('selects with Space and Enter, escapes back to Select button, and avoids nested buttons @a11y @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'First keyboard rule', 'publish')
    await team.createPolicy('admin', 'Second keyboard rule', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await selectButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(bar(page)).toBeVisible()

    const first = rowCheckbox(page, 'First keyboard rule')
    const second = rowCheckbox(page, 'Second keyboard rule')
    // No button inside a button / interactive row while selecting.
    await expect(first.locator('button, a, [role="switch"], [role="button"]')).toHaveCount(0)

    await expect(first).toBeFocused()
    await page.keyboard.press('Space')
    await expect(first).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(second).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(second).toHaveAttribute('aria-checked', 'true')
    await expect(bar(page)).toContainText('2 selected')

    await page.keyboard.press('Escape')
    await expect(bar(page)).toBeHidden()
    await expect(selectButton(page)).toBeFocused()
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`passes axe accessibility check in select mode (${theme}) @a11y @regression`, async ({ team }) => {
      await team.setReview(false)
      await team.createPolicy('admin', 'Axe checked policy', 'publish')
      const page = await team.as('admin')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await openPolicies(page, team)

      await selectButton(page).click()
      await rowCheckbox(page, 'Axe checked policy').click()
      await expect(bar(page)).toContainText('1 selected')

      const results = await new AxeBuilder({ page })
        .include('.policy-library')
        .disableRules(['color-contrast'])
        .analyze()
      expect(results.violations).toEqual([])
      const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
      expect(isDark).toBe(theme === 'dark')
    })
  }
})
