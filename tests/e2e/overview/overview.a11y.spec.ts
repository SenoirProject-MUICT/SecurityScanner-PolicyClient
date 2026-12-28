import { expect, test } from '../support/fixtures'
import { openOverview } from '../support/overview'

test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

test.describe('Overview accessibility', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('has one page heading, labelled sections, and accessible chart controls @a11y', async ({ page }) => {
    await openOverview(page)

    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible()
    for (const pattern of [/^Needs you/, /^Scans/, /^Important changes/, /^Repositories/, /^Reviews waiting/, /^Policies/, /^Ending in the next 90 days/]) {
      await expect(page.getByRole('heading', { level: 2, name: pattern })).toBeVisible()
    }

    await expect(page.locator('.date-control-trigger')).toHaveAttribute('aria-haspopup', 'dialog')
    await expect(page.getByRole('button', { name: 'Create policy' })).toBeVisible()
    await expect(page.locator('.ov-scans').getByRole('button', { name: 'Table' })).toBeVisible()
  })

  test('keyboard users can move across Scan columns and open the table @a11y', async ({ page }) => {
    await openOverview(page)
    const columns = page.locator('.ov-scans .chart-column')
    const count = await columns.count()
    expect(count).toBeGreaterThan(0)

    await columns.nth(count - 1).focus()
    await expect(columns.nth(count - 1)).toBeFocused()
    await expect(page.getByRole('tooltip')).toBeVisible()

    await page.keyboard.press('ArrowLeft')
    await expect(columns.nth(count - 2)).toBeFocused()

    await page.locator('.ov-scans').getByRole('button', { name: 'Table' }).click()
    await expect(page.locator('.ov-scans').getByRole('table', { name: /Scans/ })).toBeVisible()
  })
})
