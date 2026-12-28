import { expect, test, type Page } from '@playwright/test'
import { useChartHarness } from './harness'


const open = useChartHarness()
const scans = (page: Page) => page.getByRole('region', { name: 'Scans', exact: true })
const columns = (page: Page) => scans(page).getByRole('group', { name: /Finished scans/ }).getByRole('button')

const CASES = [
  { unit: 'hour', count: 24, heading: 'Hour', tick: '09:00', name: '09:00 to 10:00: Allowed 3, Needs review 1', quiet: '00:00 to 01:00: no scans', rows: 2, total: ['Total', '8', '1', '2', '1'] },
  { unit: 'day', count: 10, heading: 'Day', tick: '1 Dec', name: '1 Dec: Allowed 2, Needs review 1', quiet: '2 Dec: no scans', rows: 3, total: ['Total', '7', '1', '1', '2'] },
  { unit: 'week', count: 3, heading: 'Week from', tick: '30 Nov', name: '30 Nov to 6 Dec: Allowed 7, Needs review 2, Blocked 1, Scan error 1', quiet: '2 to 8 Nov: no scans', rows: 3, total: ['Total', '12', '3', '1', '1'] },
  { unit: 'month', count: 3, heading: 'Month', tick: 'Jan', name: 'January 2026: Allowed 20, Needs review 4, Blocked 2, Scan error 1', quiet: null, rows: 3, total: ['Total', '32', '5', '2', '1'] },
] as const

for (const item of CASES) {
  test(`buckets per ${item.unit}: named columns and the same numbers as a table @regression`, async ({ page }) => {
    await open(page, item.unit)
    await expect(columns(page)).toHaveCount(item.count)
    await expect(scans(page).getByRole('button', { name: item.name, exact: true })).toBeVisible()
    if (item.quiet) await expect(scans(page).getByRole('button', { name: item.quiet, exact: true })).toBeVisible()
    await expect(scans(page).getByText(item.tick, { exact: true })).toBeVisible()

    await scans(page).getByRole('button', { name: 'Table' }).click()
    const table = scans(page).getByRole('table', { name: 'Finished scans' })
    await expect(table.getByRole('columnheader')).toHaveText([item.heading, 'Allowed', 'Needs review', 'Blocked', 'Scan error'])
    // Days and hours list only the busy ones; weeks and months list all. Plus heading and total rows.
    await expect(table.getByRole('row')).toHaveCount(item.rows + 2)
    await expect(table.getByRole('row').last().locator('th, td')).toHaveText([...item.total])

    await scans(page).getByRole('button', { name: 'Chart' }).click()
    await expect(table).toBeHidden()
    await expect(columns(page)).toHaveCount(item.count)
  })
}

test('the legend says the totals and how they changed @regression', async ({ page }) => {
  await open(page, 'day')
  const legend = scans(page).getByRole('list', { name: 'Finished scans totals' }).getByRole('listitem')
  await expect(legend).toHaveText([/^Allowed 7.*4 more than before/, /^Needs review 1.*2 fewer than before/, /^Blocked 1$/, /^Scan error 2.*2 more than before/])
})

test('the chart is one tab stop and the arrow keys read every column @a11y', async ({ page }) => {
  await open(page, 'day')
  const all = columns(page)
  await expect(all.and(page.locator('[tabindex="0"]'))).toHaveCount(1)

  const last = all.last()
  await last.focus()
  await expect(page.getByRole('tooltip')).toContainText('10 Dec')
  await expect(last).toHaveCSS('outline-style', 'solid')

  await page.keyboard.press('Home')
  await expect(all.first()).toBeFocused()
  await expect(page.getByRole('tooltip')).toContainText('1 Dec')
  await page.keyboard.press('ArrowRight')
  await expect(all.nth(1)).toBeFocused()
  await expect(page.getByRole('tooltip')).toContainText('No scans')
  await page.keyboard.press('End')
  await expect(last).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toBeHidden()
})

test('needs review and scan error have a pattern as well as a colour @a11y', async ({ page }) => {
  await open(page, 'week')
  const fill = (tone: string) => scans(page).locator(`.chart-segment.chart-fill-${tone}`).first()
  await expect(fill('review')).toHaveCSS('background-image', /gradient/)
  await expect(fill('error')).toHaveCSS('background-image', /gradient/)
  await expect(fill('allow')).toHaveCSS('background-image', 'none')
})

test('dates from another year say the year @regression', async ({ page }) => {
  await open(page, 'past')
  await expect(scans(page).getByRole('button', { name: '29 to 30 Dec 2025: Allowed 2', exact: true })).toBeVisible()
  await expect(scans(page).getByRole('button', { name: '31 Dec 2025: Allowed 1', exact: true })).toBeVisible()
})

test('after Escape, a key that stays on the first or last column shows the tooltip again @a11y', async ({ page }) => {
  await open(page, 'day')
  const tooltip = page.getByRole('tooltip')
  for (const [column, keys] of [[columns(page).first(), ['ArrowLeft', 'ArrowUp', 'Home']], [columns(page).last(), ['ArrowRight', 'ArrowDown', 'End']]] as const) {
    await column.focus()
    for (const key of keys) {
      await page.keyboard.press('Escape')
      await expect(tooltip).toBeHidden()
      await page.keyboard.press(key)
      await expect(tooltip, key).toBeVisible()
      await expect(column).toBeFocused()
    }
  }
})
