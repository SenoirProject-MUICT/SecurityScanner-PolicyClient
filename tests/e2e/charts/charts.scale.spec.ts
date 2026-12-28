import { expect, test, type Page } from '@playwright/test'
import { useChartHarness } from './harness'

const open = useChartHarness()
const CHARTS = [['Plain bars', '.chart-bar'], ['Bars with before', '.chart-bar'], ['Split rows', '.chart-split']] as const

/** The drawn width of each row's bar; 0 where the row has none. */
const widths = (page: Page, chart: string, bar: string) => page.getByRole('region', { name: chart, exact: true }).getByRole('listitem')
  .filter({ has: page.locator('.chart-row-name') })
  .evaluateAll((rows, selector) => rows.map((row) => row.querySelector(selector)?.getBoundingClientRect().width ?? 0), bar)

const noSidewaysScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

async function sharesOneScale(page: Page) {
  await open(page, 'close')
  for (const [chart, bar] of CHARTS) {
    await expect(page.getByRole('region', { name: chart, exact: true })).toContainText('1,000')
    const [thousand, nines, hundred, zero] = await widths(page, chart, bar)
    expect(thousand, `${chart}: 1,000`).toBeGreaterThan(40)
    expect(nines, `${chart}: 999 is never longer than 1,000`).toBeLessThanOrEqual(thousand)
    expect(Math.abs(nines - thousand * 0.999), `${chart}: 999`).toBeLessThan(1)
    expect(Math.abs(hundred - thousand * 0.1), `${chart}: 100`).toBeLessThan(1)
    expect(zero, `${chart}: 0`).toBe(0)
  }
  await noSidewaysScroll(page)

  await open(page, 'wide')
  for (const [chart, bar] of CHARTS) {
    await expect(page.getByRole('region', { name: chart, exact: true })).toContainText('1,000,000')
    const [million, five, tenth, zero] = await widths(page, chart, bar)
    expect(Math.abs(tenth - million * 0.1), `${chart}: 100,000`).toBeLessThan(1)
    // Five in a million is a sliver: seen, and nowhere near a real share.
    expect(five, `${chart}: 5`).toBeGreaterThan(0)
    expect(five, `${chart}: 5`).toBeLessThanOrEqual(8)
    expect(zero, `${chart}: 0`).toBe(0)
  }
  await noSidewaysScroll(page)
}

test('every row of a chart uses one scale @regression', async ({ page }) => {
  await sharesOneScale(page)
})

test('every row of a chart uses one scale on a phone @mobile @regression', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await sharesOneScale(page)
})
