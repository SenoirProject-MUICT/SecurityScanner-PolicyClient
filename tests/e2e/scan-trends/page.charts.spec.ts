import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../support/fixtures'
import { seedOverview, WORKSPACE_ID } from '../support/overview'
import { switchLanguage } from '../support/help'

const path = '/scan-trends'

test('shows the five charts and their accessible numbers @smoke @a11y', async ({ page, mode }) => {
  test.skip(mode !== 'mock', 'Uses the seeded scan history')
  await seedOverview(page, { path })
  await expect(page.getByRole('heading', { name: 'Scan trends', level: 1 })).toBeVisible({ timeout: 5_000 })
  for (const chart of [/^Results/, /^Severity/, /^Reviews/, /^Risk types/, /^By repository/]) {
    await expect(page.getByRole('heading', { name: chart, level: 2 })).toBeVisible()
  }
  const reviews = page.getByRole('region', { name: 'Reviews', exact: true })
  await expect(reviews.getByRole('heading')).toHaveText(/^Reviews\s+[\d,]+$/)
  const reviewStatus = reviews.getByText('Started on these dates, status now', { exact: true })
  await expect(reviewStatus.locator('svg[aria-hidden="true"]')).toBeVisible()
  const dateControl = page.getByRole('button', { name: /Last 30 days/ })
  const filterControl = page.getByRole('button', { name: 'Filter', exact: true })
  for (const property of ['border-radius', 'border-color', 'background-color']) {
    const dateStyle = await dateControl.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), property)
    await expect(filterControl).toHaveCSS(property, dateStyle)
  }
  const results = page.getByRole('region', { name: 'Results', exact: true })
  const firstColumn = results.getByRole('group', { name: /Finished scans, by day/ }).getByRole('button').last()
  await firstColumn.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(results.getByRole('group', { name: /Finished scans, by day/ }).getByRole('button').nth(28)).toBeFocused()
  await results.getByRole('button', { name: 'Table' }).focus()
  await page.keyboard.press('Enter')
  await expect(results.getByRole('table')).toBeVisible()
  for (const name of ['Severity', 'Reviews']) {
    const chart = page.getByRole('region', { name, exact: true })
    await chart.getByRole('button', { name: 'Table' }).click()
    await expect(chart.getByRole('table')).toBeVisible()
  }
  const repositories = page.getByRole('region', { name: 'By repository' })
  await expect(repositories.getByRole('img').first()).toBeVisible()
  await expect(repositories.getByRole('list', { name: 'By repository totals' }).getByRole('listitem'))
    .toHaveText(['Allowed', 'Needs review', 'Blocked', 'Scan error'])
  const hiddenInstructions = page.getByRole('region', { name: 'Risk types' }).getByRole('button', { name: /Hidden instructions/ })
  await expect(hiddenInstructions.locator('.chart-bar')).toHaveCSS('background-color', 'rgb(74, 120, 181)')
  expect((await new AxeBuilder({ page }).include('.scan-trends-page').analyze()).violations).toEqual([])
})

test('shares dates with Overview and restores the selection with Back and refresh @regression', async ({ page, mode }) => {
  test.skip(mode !== 'mock', 'Uses the seeded scan history')
  await seedOverview(page, { path: path + '?range=90d' })
  await expect(page.getByRole('button', { name: /Last 90 days/ })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Main' })
  await nav.getByRole('link', { name: 'Overview', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${WORKSPACE_ID}\\?range=90d$`))
  await nav.getByRole('link', { name: 'Scan trends', exact: true }).click()
  await page.getByRole('button', { name: /Last 90 days/ }).click()
  await page.getByRole('button', { name: /^Last year/ }).click()
  await expect(page).toHaveURL(/range=1y/)
  await page.goBack()
  await page.reload()
  await expect(page.getByRole('button', { name: /Last 90 days/ })).toBeVisible()
})

test('keeps the date control and repository filter usable at 390 px @mobile', async ({ page, mode }) => {
  test.skip(mode !== 'mock', 'Uses the seeded scan history')
  await page.setViewportSize({ width: 390, height: 844 })
  await seedOverview(page, { path, theme: 'dark' })
  const reviewStatus = page.getByText('Started on these dates, status now', { exact: true })
  await expect(reviewStatus.locator('..')).toHaveCSS('flex-direction', 'column')
  const hiddenInstructions = page.getByRole('region', { name: 'Risk types' }).getByRole('button', { name: /Hidden instructions/ })
  await expect(hiddenInstructions.locator('.chart-bar')).toHaveCSS('background-color', 'rgb(95, 143, 208)')
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  const filter = page.getByRole('dialog', { name: 'Filter scans' })
  await expect(filter.getByRole('group', { name: 'Repository' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(filter).toBeHidden()
  await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeFocused()
  await page.getByRole('button', { name: /Last 30 days/ }).click()
  await expect(page.getByRole('dialog', { name: 'Choose dates' })).toBeVisible()
})

test('the Thai Results chart localizes its scan nouns, empty bucket detail and unit instructions @regression', async ({ page, mode }) => {
  test.skip(mode !== 'mock', 'Uses the seeded scan history')
  await seedOverview(page, { path })
  await expect(page.getByRole('heading', { name: 'Scan trends', level: 1 })).toBeVisible({ timeout: 5_000 })
  await switchLanguage(page, 'th')
  await expect(page.getByRole('heading', { name: 'แนวโน้มการสแกน', level: 1 })).toBeVisible()
  const results = page.getByRole('region', { name: 'ผลลัพธ์', exact: true })
  const group = results.getByRole('group', { name: /การสแกนที่เสร็จแล้ว ตามวัน/ })
  await expect(group).toBeVisible()
  const labels = await group.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? ''))
  expect(labels.some((label) => label.includes('ไม่มีการสแกน'))).toBe(true)
  expect(labels.every((label) => !/\bscans?\b/i.test(label))).toBe(true)
  const empty = group.getByRole('button', { name: /ไม่มีการสแกน/ }).first()
  await empty.focus()
  await expect(results.getByTestId('chart-day-detail')).toContainText('ไม่มีการสแกน')
  await expect(results.getByTestId('chart-day-detail')).not.toContainText('scans')
})
