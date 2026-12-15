import { expect, test } from '../support/fixtures'
import { controlledChartStorage, dayKey, fullDayLabel, openOverview } from '../support/overview'
import { MOCK_KEYS } from '../support/seed-mock'

test.skip(({ mode }) => mode !== 'mock', 'The Overview chart is driven by the mock client seed.')

const chart = (page: Parameters<typeof openOverview>[0]) => page.locator('.ov-changes')
const dayButton = (page: Parameters<typeof openOverview>[0], offsetDays: number) => chart(page).locator(`button.ov-chart-day[data-day="${dayKey(offsetDays)}"]`)

test.describe('Overview policy changes chart', () => {
  test('each day stacks segment counts that add up to the day total @smoke @regression', async ({ page }) => {
    await openOverview(page, { storage: controlledChartStorage(), period: 7 })

    const days = chart(page).locator('button.ov-chart-day')
    await expect(days).toHaveCount(7)

    const data = await days.evaluateAll((buttons) => buttons.map((button) => ({
      day: button.getAttribute('data-day'),
      total: Number(button.getAttribute('data-total')),
      counts: ['active', 'draft', 'scheduled', 'inactive'].map((category) => Number(button.getAttribute(`data-${category}`))),
    })))
    for (const day of data) {
      expect(day.total, `day ${day.day} total`).toBe(day.counts.reduce((sum, count) => sum + count, 0))
    }

    const today = await dayButton(page, 0).evaluate((button) => ({
      total: Number(button.getAttribute('data-total')),
      active: Number(button.getAttribute('data-active')),
      draft: Number(button.getAttribute('data-draft')),
      scheduled: Number(button.getAttribute('data-scheduled')),
      inactive: Number(button.getAttribute('data-inactive')),
    }))
    expect(today).toEqual({ total: 5, active: 2, draft: 1, scheduled: 0, inactive: 2 })

    // The rendered stacked segments of each day carry the same values as the day's data.
    for (const offset of [0, -1, -3]) {
      const key = dayKey(offset)
      const segments = await chart(page).locator(`.ov-chart-segment[data-segment-day="${key}"]`).evaluateAll((rects) => rects.map((rect) => ({
        category: rect.getAttribute('data-segment-category'),
        value: Number(rect.getAttribute('data-segment-value')),
      })))
      const button = dayButton(page, offset)
      const expected = {
        active: Number(await button.getAttribute('data-active')),
        draft: Number(await button.getAttribute('data-draft')),
        scheduled: Number(await button.getAttribute('data-scheduled')),
        inactive: Number(await button.getAttribute('data-inactive')),
      }
      const rendered = Object.fromEntries(segments.map((segment) => [segment.category, segment.value]))
      for (const [category, value] of Object.entries(expected)) {
        if (value > 0) expect(rendered[category], `${key} ${category} segment`).toBe(value)
        else expect(rendered[category], `${key} ${category} segment`).toBeUndefined()
      }
      expect(segments.reduce((sum, segment) => sum + segment.value, 0)).toBe(Number(await button.getAttribute('data-total')))
    }
  })

  test('hover and keyboard focus show the date, total and exact counts per category @a11y', async ({ page }) => {
    await openOverview(page, { storage: controlledChartStorage(), period: 7 })

    const today = dayButton(page, 0)
    const todayName = `${fullDayLabel(0)}: 5 changes: 2 active, 1 draft, 2 inactive`
    await expect(today).toHaveAccessibleName(todayName)
    await expect(dayButton(page, -2)).toHaveAccessibleName(`${fullDayLabel(-2)}: 0 changes`)
    await expect(dayButton(page, -1)).toHaveAccessibleName(`${fullDayLabel(-1)}: 1 change: 1 draft`)

    await today.hover()
    const tooltip = page.getByRole('tooltip')
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toContainText(fullDayLabel(0))
    await expect(tooltip).toContainText('5 changes')
    for (const [category, count] of [['active', 2], ['draft', 1], ['scheduled', 0], ['inactive', 2]] as const) {
      await expect(tooltip.locator(`.ov-day-detail-row[data-category="${category}"]`)).toHaveText(new RegExp(`${count}$`))
    }

    // Arrow keys move between days and update both focus and the tooltip.
    await page.mouse.move(0, 0)
    await today.focus()
    await expect(today).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    const yesterday = dayButton(page, -1)
    await expect(yesterday).toBeFocused()
    await expect(tooltip).toContainText(fullDayLabel(-1))
    await expect(tooltip).toContainText('1 change')
    await page.keyboard.press('ArrowRight')
    await expect(today).toBeFocused()
    await page.keyboard.press('Home')
    await expect(dayButton(page, -6)).toBeFocused()
    await expect(tooltip).toContainText(fullDayLabel(-6))
    await page.keyboard.press('End')
    await expect(today).toBeFocused()

    // Leaving the chart hides the tooltip.
    await page.keyboard.press('Tab')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
  })

  test('legend totals match the period and the table view gives the same data as text @a11y', async ({ page }) => {
    await openOverview(page, { storage: controlledChartStorage(), period: 7 })

    const legend = chart(page).getByRole('list', { name: 'Change totals for the last 7 days' })
    for (const [category, total] of [['active', 2], ['draft', 2], ['scheduled', 1], ['inactive', 2]] as const) {
      await expect(legend.locator(`li[data-category="${category}"]`)).toContainText(String(total))
    }
    const legendTotal = await legend.locator('li strong').evaluateAll((items) => items.reduce((sum, item) => sum + Number(item.textContent), 0))
    expect(legendTotal).toBe(7)

    const toggle = chart(page).getByRole('button', { name: 'View as table' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await expect(chart(page).getByRole('button', { name: 'Hide table' })).toHaveAttribute('aria-expanded', 'true')

    const table = page.getByRole('table', { name: 'Policy changes per day for the last 7 days' })
    await expect(table).toBeVisible()
    await expect(table.locator('tbody tr')).toHaveCount(7)
    const rows = await table.locator('tbody tr').evaluateAll((items) => items.map((row) => Array.from(row.querySelectorAll('th, td')).map((cell) => cell.textContent?.trim())))
    const buttons = await chart(page).locator('button.ov-chart-day').evaluateAll((items) => items.map((button) => ({
      day: button.getAttribute('data-day'),
      label: button.getAttribute('aria-label')?.split(':')[0],
      total: Number(button.getAttribute('data-total')),
      active: Number(button.getAttribute('data-active')),
      draft: Number(button.getAttribute('data-draft')),
      scheduled: Number(button.getAttribute('data-scheduled')),
      inactive: Number(button.getAttribute('data-inactive')),
    })))
    expect(rows).toEqual(buttons.map((day) => [day.label, String(day.active), String(day.draft), String(day.scheduled), String(day.inactive), String(day.total)]))
    await expect(table.locator('tfoot')).toContainText('Total')
    const foot = await table.locator('tfoot tr').evaluate((row) => Array.from(row.querySelectorAll('th, td')).map((cell) => cell.textContent?.trim()))
    expect(foot).toEqual(['Total', '2', '2', '1', '2', '7'])

    await chart(page).getByRole('button', { name: 'Hide table' }).click()
    await expect(table).toHaveCount(0)
  })

  test('the period control changes the chart window and keeps it in the URL @smoke @regression', async ({ page }) => {
    await openOverview(page, { storage: controlledChartStorage() })

    const period = page.getByRole('radiogroup', { name: 'Period' })
    await expect(period.getByRole('radio', { name: '7 days' })).toHaveAttribute('aria-checked', 'true')
    await expect(chart(page).locator('button.ov-chart-day')).toHaveCount(7)
    await expect(chart(page).locator('.recharts-xAxis .recharts-cartesian-axis-tick')).toHaveCount(7)

    await period.getByRole('radio', { name: '30 days' }).click()
    await expect(page).toHaveURL(/[?&]period=30/)
    await expect(period.getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'true')
    await expect(chart(page).locator('button.ov-chart-day')).toHaveCount(30)
    // Labels every 5 days keep a month readable, with thin bars.
    const ticks30 = chart(page).locator('.recharts-xAxis .recharts-cartesian-axis-tick')
    expect(await ticks30.count()).toBeGreaterThanOrEqual(4)
    expect(await ticks30.count()).toBeLessThanOrEqual(8)
    const barWidths = await chart(page).locator('.ov-chart-segment').evaluateAll((rects) => rects.map((rect) => Number(rect.getAttribute('width'))))
    expect(Math.max(...barWidths)).toBeLessThanOrEqual(10)

    await page.reload()
    await expect(page.getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'true')
    await expect(chart(page).locator('button.ov-chart-day')).toHaveCount(30)

    await page.getByRole('radio', { name: '90 days' }).click()
    await expect(page).toHaveURL(/[?&]period=90/)
    await expect(chart(page).locator('button.ov-chart-day')).toHaveCount(90)
    const ticks90 = chart(page).locator('.recharts-xAxis .recharts-cartesian-axis-tick')
    expect(await ticks90.count()).toBeLessThanOrEqual(8)
  })

  test('an empty period shows an explicit empty state instead of a blank chart @regression', async ({ page }) => {
    await openOverview(page, {
      storage: { ...controlledChartStorage(), [MOCK_KEYS.activity]: '[]' },
      period: 30,
    })

    await expect(chart(page)).toContainText('No policy changes in the last 30 days.')
    await expect(chart(page).locator('button.ov-chart-day')).toHaveCount(0)
    await expect(page.locator('.ov-stat[data-stat="changes"] .ov-stat-value')).toHaveText('0')
  })

  test('the Changes number and delta follow the selected period', async ({ page }) => {
    await openOverview(page, { storage: controlledChartStorage() })
    const stat = page.locator('.ov-stat[data-stat="changes"]')
    await expect(stat.locator('.ov-stat-label')).toHaveText('Changes, last 7 days')
    await expect(stat.locator('.ov-stat-value')).toHaveText('7')
    await expect(stat.locator('.ov-stat-note')).toContainText('+3 vs the 7 days before')

    await page.getByRole('radio', { name: '30 days' }).click()
    await expect(stat.locator('.ov-stat-label')).toHaveText('Changes, last 30 days')
    await expect(stat.locator('.ov-stat-value')).toHaveText('11')
    await expect(stat.locator('.ov-stat-note')).toContainText('+11 vs the 30 days before')
  })
})
