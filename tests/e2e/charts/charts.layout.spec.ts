import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { useChartHarness } from './harness'

const open = useChartHarness()
const noSidewaysScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const accessible = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])

for (const theme of ['light', 'dark']) {
  test(`charts and their tables pass the accessibility check in ${theme} @a11y`, async ({ page }) => {
    await open(page, 'day', theme)
    await expect(page.getByRole('group', { name: /Finished scans/ })).toBeVisible()
    await expect(page.locator('html')).toHaveClass(theme)
    await accessible(page)
    // Each press renames that button to "Chart", so always take the first one left.
    const tables = page.getByRole('button', { name: 'Table' })
    for (let left = await tables.count(); left > 0; left -= 1) await tables.first().click()
    await expect(page.getByRole('table')).toHaveCount(6)
    await accessible(page)
  })

  test(`phone: charts fit and pass the accessibility check in ${theme} @mobile @a11y`, async ({ page }) => {
    await open(page, 'month', theme)
    await expect(page.locator('html')).toHaveClass(theme)
    await expect(page.getByRole('group', { name: /Finished scans/ })).toBeVisible()
    await noSidewaysScroll(page)
    await accessible(page)
  })
}

test('very large numbers stay readable and inside the page @regression', async ({ page }) => {
  await open(page, 'huge')
  await expect(page.getByRole('list', { name: 'Finished scans totals' })).toContainText('7,000,000')
  await expect(page.getByRole('region', { name: 'Reviews waiting' })).toContainText('3,000,000')
  // The axis labels sit inside the chart's own box, not cut off on the left.
  const chart = page.getByRole('region', { name: 'Scans', exact: true })
  const box = (await chart.boundingBox())!
  for (const label of await chart.locator('.chart-grid-label').all()) expect((await label.boundingBox())!.x).toBeGreaterThanOrEqual(box.x - 0.5)
  await noSidewaysScroll(page)
})

test('very long names wrap on desktop @regression', async ({ page }) => {
  await open(page, 'long')
  await expect(page.getByRole('region', { name: 'Repositories' })).toContainText('support-skills-with-a-very-long')
  await noSidewaysScroll(page)
})

test('very long names wrap on a phone, in rows and tables @mobile @regression', async ({ page }) => {
  await open(page, 'long')
  await expect(page.getByRole('region', { name: 'Repositories' })).toContainText('support-skills-with-a-very-long')
  await noSidewaysScroll(page)
  await page.getByRole('region', { name: 'Repositories' }).getByRole('button', { name: 'Table' }).click()
  await noSidewaysScroll(page)
})
