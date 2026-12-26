import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { NOW, auditEntry, downloadButton, filterSheet, filtersButton, many, openAuditLog, row, searchBox, story } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

test.describe('Audit log on a phone', () => {
  test('fits, with rows and buttons big enough to press @mobile', async ({ page }) => {
    const long = 'legacy-regulatory-data-retention-exemption-2019-emea-and-everything-else-that-was-ever-added-to-it'
    await openAuditLog(page, { entries: [auditEntry({ id: '2000', at: '2026-12-26T07:59:00Z', action: 'label.merged', label: long, details: { into: long, policy_count: 200 } }), ...story()] })
    await expect(row(page, /approved Block secrets/)).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const target of [row(page, /approved Block secrets/), row(page, /merged the label/)]) {
      expect(Math.round((await target.boundingBox())!.height)).toBeGreaterThanOrEqual(60)
    }
    // The search field is pressed anywhere on its pill, which is the input's label.
    for (const target of [filtersButton(page), downloadButton(page), searchBox(page).locator('..')]) {
      expect(Math.round((await target.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
    }
    await row(page, /merged the label/).click()
    expect((await page.getByRole('button', { name: 'Copy link to this entry' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('keeps the day in view while scrolling @mobile', async ({ page }) => {
    await openAuditLog(page, { entries: many(40) })
    await expect(row(page, /created the label Label 1 /)).toBeVisible()
    await row(page, /created the label Label 30 /).scrollIntoViewIfNeeded()
    const day = page.getByRole('heading', { level: 2, name: /Today/ })
    await expect(day).toBeInViewport()
    // The heading that rows slide under is the panel's own colour, so it reads as text, not as a box.
    const panel = await page.getByRole('banner').evaluate((element) => getComputedStyle(element).backgroundColor)
    await expect(day).toHaveCSS('background-color', panel)
  })

  test('opens the filters and the download from the bottom @mobile', async ({ page }) => {
    await openAuditLog(page)
    const bottom = async (name: string | RegExp) => {
      const dialog = page.getByRole('dialog', { name })
      await expect(dialog).toBeVisible()
      await expect.poll(async () => { const box = (await dialog.boundingBox())!; return Math.round(box.y + box.height - page.viewportSize()!.height) }).toBe(0)
      expect((await dialog.boundingBox())!.width).toBe(page.viewportSize()!.width)
    }
    await filtersButton(page).click()
    await bottom('Filters')
    expect((await filterSheet(page).getByRole('radio', { name: 'Any time' }).locator('..').boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Escape')
    await expect(filterSheet(page)).toBeHidden()
    await downloadButton(page).click()
    await bottom(/^Download/)
  })
})
