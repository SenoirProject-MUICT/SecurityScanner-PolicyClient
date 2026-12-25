import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { NOW, downloadButton, filterSheet, filtersButton, openAuditLog, row } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

/** Scans one surface of this page; the sidebar around it has its own specs. */
const violations = async (page: Page, surface: string) => (await new AxeBuilder({ page }).include(surface).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target}`)

test.describe('Audit log with a keyboard and a screen reader', () => {
  test('opens a row with Enter and Space, and returns focus after a sheet or box @regression', async ({ page }) => {
    await openAuditLog(page)
    const first = row(page, /approved Block secrets/)
    await first.focus()
    await page.keyboard.press('Enter')
    await expect(first).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Space')
    await expect(first).toHaveAttribute('aria-expanded', 'false')

    await filtersButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(filterSheet(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(filterSheet(page)).toBeHidden()
    await expect(filtersButton(page)).toBeFocused()

    await downloadButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: /^Download/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(downloadButton(page)).toBeFocused()
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`has no accessibility violations in ${theme} @a11y`, async ({ page }) => {
      await openAuditLog(page, { theme })
      await row(page, /changed Priya Nair’s role/).click()
      await expect(page.getByText('Entry number')).toBeVisible()
      expect(await violations(page, '.audit-page')).toEqual([])
      await filtersButton(page).click()
      await filterSheet(page).getByRole('radio', { name: 'Choose dates' }).check()
      await expect(filterSheet(page).getByLabel('From')).toBeVisible()
      expect(await violations(page, '.audit-sheet')).toEqual([])
    })
  }
})
