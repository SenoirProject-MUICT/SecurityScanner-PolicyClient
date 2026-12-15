import { expect, test } from '../support/fixtures'
import { controlledChartStorage, dayKey, fullDayLabel, openOverview } from '../support/overview'

test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

test.describe('Overview on a phone', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
  })

  test('stacks sections in the report order with no horizontal scroll @mobile @regression', async ({ page }) => {
    await openOverview(page)

    const order = ['.ov-attention', '.ov-stats', '.ov-changes', '.ov-status', '.ov-coming', '.ov-recent', '.ov-review']
    const tops: number[] = []
    for (const selector of order) {
      const box = await page.locator(selector).boundingBox()
      expect(box, selector).not.toBeNull()
      tops.push(box!.y)
    }
    for (let index = 1; index < tops.length; index += 1) {
      expect(tops[index], `${order[index]} below ${order[index - 1]}`).toBeGreaterThan(tops[index - 1])
    }

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)

    // Opening the table keeps its own scroll inside the section rather than widening the page.
    await page.locator('.ov-text-toggle').click()
    await expect(page.getByRole('table', { name: /Policy changes per day/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('the rich workspace is about two screens tall @mobile @regression', async ({ page }) => {
    await openOverview(page)
    // The panel scrolls, not the document: its content plus the top bar is what the page used to measure.
    const height = await page.evaluate(() => document.querySelector<HTMLElement>('.app-panel-scroll')!.scrollHeight + document.querySelector<HTMLElement>('.app-panel > .topbar')!.offsetHeight)
    // The wireframe measured about 1760px against 2,980px before the redesign.
    expect(height).toBeGreaterThan(1400)
    expect(height).toBeLessThan(2100)
  })

  test('every control has a 44px tap target and the period control works by thumb @mobile @a11y', async ({ page }) => {
    await openOverview(page)

    for (const label of ['7 days', '30 days', '90 days']) {
      const option = page.locator('.ov-period-option').filter({ hasText: label })
      const box = await option.boundingBox()
      expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44)
      expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(44)
    }
    const create = page.getByRole('button', { name: 'Create policy' })
    const createBox = await create.boundingBox()
    expect(createBox!.height).toBeGreaterThanOrEqual(44)
    expect(createBox!.width).toBeGreaterThanOrEqual(44)

    for (const selector of ['.ov-attention-row', '.ov-status-row', '.ov-policy-row', '.ov-coming-row', '.ov-review-row', '.ov-text-toggle', '.ov-link']) {
      const boxes = await page.locator(selector).evaluateAll((elements) => elements
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => element.getBoundingClientRect().height))
      expect(boxes.length, selector).toBeGreaterThan(0)
      for (const boxHeight of boxes) expect(boxHeight, selector).toBeGreaterThanOrEqual(44)
    }

    await page.getByRole('radio', { name: '30 days' }).click()
    await expect(page).toHaveURL(/[?&]period=30/)
    await expect(page.locator('.ov-changes .ov-chart-day')).toHaveCount(30)
  })

  test('needs attention shows three rows first and reveals the rest @mobile @regression', async ({ page }) => {
    await openOverview(page)
    const rows = page.locator('.ov-attention-row')
    await expect(rows).toHaveCount(6)
    await expect(rows.nth(2)).toBeVisible()
    await expect(rows.nth(3)).toBeHidden()

    const more = page.getByRole('button', { name: 'Show 3 more' })
    await expect(more).toBeVisible()
    expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await more.click()
    await expect(rows.nth(3)).toBeVisible()
    await expect(rows.nth(5)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible()
  })

  test('tapping a day in the chart shows its detail below the chart @mobile @regression', async ({ page }) => {
    await openOverview(page, { storage: controlledChartStorage() })

    const detail = page.getByTestId('chart-day-detail')
    await expect(detail).toBeHidden()
    await page.locator(`.ov-chart-day[data-day="${dayKey(0)}"]`).click()
    await expect(detail).toBeVisible()
    await expect(detail).toContainText(fullDayLabel(0))
    await expect(detail).toContainText('5 changes')
    await expect(detail.locator('.ov-day-detail-row[data-category="active"]')).toContainText('2')
    await expect(detail.locator('.ov-day-detail-row[data-category="draft"]')).toContainText('1')
    await expect(detail.locator('.ov-day-detail-row[data-category="inactive"]')).toContainText('2')
    await expect(detail.locator('.ov-day-detail-row[data-category="scheduled"]')).toContainText('0')
    // The desktop hover tooltip is not shown on a phone; the detail below replaces it.
    await expect(page.getByRole('tooltip')).toBeHidden()

    await page.locator(`.ov-chart-day[data-day="${dayKey(-1)}"]`).click()
    await expect(detail).toContainText(fullDayLabel(-1))
    await expect(detail).toContainText('1 change')
  })
})
