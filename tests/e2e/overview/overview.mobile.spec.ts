import { expect, test } from '../support/fixtures'
import { openOverview } from '../support/overview'

test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

test.describe('Overview on a phone', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
  })

  test('stacks sections in design order with no horizontal scroll @mobile @regression', async ({ page }) => {
    await openOverview(page)

    const order = ['.ov-needs', '.ov-scans', '.ov-changes', '.ov-repos', '.ov-waiting', '.ov-policies', '.ov-ending']
    const tops: number[] = []
    for (const selector of order) {
      const box = await page.locator(selector).boundingBox()
      expect(box, selector).not.toBeNull()
      tops.push(box!.y)
    }
    for (let index = 1; index < tops.length; index += 1) {
      expect(tops[index], `${order[index]} below ${order[index - 1]}`).toBeGreaterThan(tops[index - 1])
    }

    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

    // Opening the table keeps horizontal scroll inside the table wrapper.
    await page.locator('.ov-scans').getByRole('button', { name: 'Table' }).click()
    await expect(page.locator('.ov-scans').getByRole('table', { name: /Scans/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('date control opens as a bottom sheet and tap targets are at least 44px @mobile @a11y', async ({ page }) => {
    await openOverview(page)

    const trigger = page.locator('.date-control-trigger')
    expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    const create = page.getByRole('button', { name: 'Create policy' })
    expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(44)

    await trigger.click()
    const sheet = page.getByRole('dialog', { name: 'Choose dates' })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name: /Last 7 days/ }).click()
    await expect(page).toHaveURL(/[?&]range=7d/)
  })

  test('Needs you rows use chevron links with no buttons on phone @mobile @a11y', async ({ page }) => {
    await openOverview(page)

    await expect(page.getByRole('link', { name: 'Scan again 1 scan error' })).toBeVisible()
    const rows = page.locator('.ov-needs .ov-nl > li')
    await expect(rows).toHaveCount(5)
    for (const row of await rows.all()) {
      await expect(row.locator('.ov-nl-action')).toBeHidden()
      const link = row.locator('a.ov-nl-go')
      await expect(link).toBeVisible()
      expect((await link.getAttribute('aria-label')) ?? '').toMatch(/^(Review|Fix|Open|Scan again) \d+/)
      expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      const titleBox = await row.locator('h3').boundingBox()
      const detailBox = await row.locator('p').boundingBox()
      expect(detailBox!.y).toBeGreaterThan(titleBox!.y + titleBox!.height - 4)
    }
  })
})
