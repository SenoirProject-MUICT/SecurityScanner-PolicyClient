import { expect, test } from '../support/fixtures'
import { openOverview } from '../support/overview'

test.skip(({ mode }) => mode !== 'mock', 'Overview date switching is driven by the mock client.')

test.describe('Overview dates', () => {
  test('defaults to Last 30 days and updates only dated blocks while Now blocks stay fixed @smoke @regression', async ({ page }) => {
    await openOverview(page)

    const trigger = page.locator('.date-control-trigger')
    await expect(trigger).toContainText('Last 30 days')

    const needsBefore = await page.locator('.ov-needs h2').innerText()
    const policiesBefore = await page.locator('.ov-policies h2').innerText()
    const waitingBefore = await page.locator('.ov-waiting h2').innerText()
    const scansBefore = await page.locator('.ov-scans h2').innerText()

    await trigger.click()
    await page.getByRole('dialog', { name: 'Choose dates' }).getByRole('button', { name: 'Last 7 days' }).click()
    await expect(page).toHaveURL(/[?&]range=7d/)
    await expect(trigger).toContainText('Last 7 days')
    await expect(page.locator('.ov-scans .chart-column')).toHaveCount(7)
    await expect(page.locator('.ov-scans h2')).not.toHaveText(scansBefore)

    // "Now" blocks stay unchanged.
    await expect(page.locator('.ov-needs h2')).toHaveText(needsBefore)
    await expect(page.locator('.ov-policies h2')).toHaveText(policiesBefore)
    await expect(page.locator('.ov-waiting h2')).toHaveText(waitingBefore)

    // Reload keeps dates.
    await page.reload()
    await expect(page.locator('.date-control-trigger')).toContainText('Last 7 days')
    await expect(page.locator('.ov-scans .chart-column')).toHaveCount(7)

    // Back restores previous range.
    await page.goBack()
    await expect(page.locator('.date-control-trigger')).toContainText('Last 30 days')
  })

  test('wrong address falls back to Last 30 days @regression', async ({ page }) => {
    await openOverview(page, { query: 'range=custom&from=2026-12-20&to=2026-12-01' })
    await expect(page.locator('.date-control-trigger')).toContainText('Last 30 days')
  })

  test('Last year groups scans by month @regression', async ({ page }) => {
    await openOverview(page)
    await page.locator('.date-control-trigger').click()
    await page.getByRole('dialog', { name: 'Choose dates' }).getByRole('button', { name: 'Last year' }).click()
    await expect(page).toHaveURL(/[?&]range=1y/)
    await expect(page.locator('.ov-scans')).toHaveAttribute('aria-busy', 'false')
    await expect.poll(() => page.locator('.ov-scans .chart-column').count()).toBeGreaterThanOrEqual(12)
    await expect.poll(() => page.locator('.ov-scans .chart-column').count()).toBeLessThanOrEqual(13)
  })
})
