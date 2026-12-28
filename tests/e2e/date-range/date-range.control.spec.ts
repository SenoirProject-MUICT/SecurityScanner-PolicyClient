import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { startHarnessServer, type HarnessServer } from './server'

let harness: HarnessServer

test.beforeAll(async () => {
  harness = await startHarnessServer()
})

test.afterAll(async () => {
  await harness?.close()
})

const FIXED_TIME = new Date('2026-12-27T05:00:00Z') // 12:00 in Asia/Bangkok
const MIN_DAY = '2025-06-01'

test.describe('DateRangeControl desktop', () => {
  test.use({ timezoneId: 'Asia/Bangkok', viewport: { width: 1440, height: 900 } })

  test('defaults to last 30 days and applies every quick choice immediately @regression', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    const trigger = page.getByRole('button', { name: /Last 30 days/i })
    await expect(trigger).toBeVisible()
    await expect(trigger).toContainText('28 Nov to 27 Dec')
    await expect(page.getByTestId('zone')).toHaveText('GMT+7')

    const cases = [
      { choice: 'Today', range: 'today', label: 'Today', sub: '27 Dec' },
      { choice: 'Last 7 days', range: '7d', label: 'Last 7 days', sub: '21 to 27 Dec' },
      { choice: 'Last 90 days', range: '90d', label: 'Last 90 days', sub: '29 Sep to 27 Dec' },
      { choice: 'Last year', range: '1y', label: 'Last year', sub: '28 Dec 2025 to 27 Dec' },
      { choice: 'Last 30 days', range: '30d', label: 'Last 30 days', sub: '28 Nov to 27 Dec' },
    ]

    for (const item of cases) {
      await page.locator('.date-control-trigger').click()
      const dialog = page.getByRole('dialog', { name: 'Choose dates' })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('Your time, GMT+7')
      await dialog.getByRole('button', { name: item.choice, exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(page).toHaveURL(new RegExp(`range=${item.range}`))
      await expect(page.getByTestId('label')).toHaveText(item.label)
      await expect(page.getByTestId('sub')).toHaveText(item.sub)
    }
  })

  test('supports One day mode, Cancel discards draft, Show applies and survives refresh @regression', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    await page.locator('.date-control-trigger').click()
    const dialog = page.getByRole('dialog', { name: 'Choose dates' })
    await dialog.getByRole('button', { name: 'One day', exact: true }).click()
    await dialog.getByRole('button', { name: /December 24th, 2026|24 December 2026|December 24, 2026/i }).click()
    await expect(dialog).toContainText('24 Dec')
    await expect(dialog).toContainText('1 day')

    // Cancel discards draft
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('range')).toHaveText('30d')

    // Open again and apply Show
    await page.locator('.date-control-trigger').click()
    await dialog.getByRole('button', { name: 'One day', exact: true }).click()
    await dialog.getByRole('button', { name: /December 24th, 2026|24 December 2026|December 24, 2026/i }).click()
    await dialog.getByRole('button', { name: 'Show' }).click()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(/range=custom&from=2026-12-24&to=2026-12-24|from=2026-12-24&to=2026-12-24/)
    await expect(page.getByTestId('label')).toHaveText('Thu 24 Dec')
    await expect(page.getByTestId('bucket')).toHaveText('hour')
    await expect(page.getByTestId('previous')).toHaveText('none')

    // Survives refresh
    await page.reload()
    await expect(page.getByTestId('label')).toHaveText('Thu 24 Dec')
    await expect(page.getByTestId('from')).toHaveText('2026-12-24')
    await expect(page.getByTestId('to')).toHaveText('2026-12-24')
  })

  test('supports From and to range across months and enforces the 1 year limit @regression', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    await page.locator('.date-control-trigger').click()
    const dialog = page.getByRole('dialog', { name: 'Choose dates' })
    await dialog.getByRole('button', { name: 'From and to', exact: true }).click()
    await dialog.getByRole('button', { name: /November 23rd, 2026|23 November 2026|November 23, 2026/i }).click()
    await dialog.getByRole('button', { name: /December 11th, 2026|11 December 2026|December 11, 2026/i }).click()
    await expect(dialog).toContainText('23 Nov to 11 Dec')
    await expect(dialog).toContainText('19 days')
    await dialog.getByRole('button', { name: 'Show' }).click()
    await expect(page.getByTestId('days')).toHaveText('19')
    await expect(page.getByTestId('previous')).toHaveText('2026-11-04..2026-11-22')

    // Future days are disabled, and the Next arrow is aria-disabled and pale when only future months follow
    await page.locator('.date-control-trigger').click()
    await expect(dialog.getByRole('button', { name: /December 28th, 2026|28 December 2026|December 28, 2026/i })).toBeDisabled()
    const nextButton = dialog.getByRole('button', { name: /next month/i })
    await expect(nextButton).toHaveAttribute('aria-disabled', 'true')
    const nextOpacity = await nextButton.evaluate((el) => Number(getComputedStyle(el).opacity))
    expect(nextOpacity).toBeLessThan(0.5)

    // Picking a start day over 1 year ago disables days beyond day 366
    await page.goto(`${harness.url}/?minDay=2025-01-01&range=custom&from=2025-06-10&to=2025-06-15`)
    await page.locator('.date-control-trigger').click()
    await dialog.getByRole('button', { name: 'From and to', exact: true }).click()
    await dialog.getByRole('button', { name: /June 10th, 2025|10 June 2025|June 10, 2025/i }).click()
    await expect(dialog).toContainText('up to 1 year')
    // Move forward to June 2026 (12 months ahead)
    for (let i = 0; i < 12; i++) {
      await dialog.getByRole('button', { name: /next month/i }).click()
    }
    // 2025-06-10 + 365 days = 2026-06-10 (day 366, enabled); 2026-06-11 (day 367, disabled)
    await expect(dialog.getByRole('button', { name: /June 10th, 2026|10 June 2026|June 10, 2026/i })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: /June 11th, 2026|11 June 2026|June 11, 2026/i })).toBeDisabled()
  })

  test('falls back safely when the address has invalid dates @regression', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?range=custom&from=2025-01-01&to=2026-12-01`)
    await expect(page.getByTestId('range')).toHaveText('30d')
    await expect(page.getByTestId('label')).toHaveText('Last 30 days')

    await page.goto(`${harness.url}/?range=bogus`)
    await expect(page.getByTestId('range')).toHaveText('30d')
  })

  test('updates relative ranges when midnight passes and when the clock changes @regression', async ({ page }) => {
    // Start 5 minutes before local midnight in Bangkok (2026-12-27 23:55 GMT+7 = 16:55Z)
    await page.clock.install({ time: new Date('2026-12-27T16:55:00Z') })
    await page.goto(`${harness.url}/?range=today`)
    await expect(page.getByTestId('from')).toHaveText('2026-12-27')
    await expect(page.getByTestId('sub')).toHaveText('27 Dec')

    // Fast-forward past midnight to 00:05 on 28 Dec
    await page.clock.fastForward(10 * 60 * 1000)
    await expect(page.getByTestId('from')).toHaveText('2026-12-28')
    await expect(page.getByTestId('sub')).toHaveText('28 Dec')

    // Clock jumps forward to 2027-01-02 on tab focus
    await page.clock.setFixedTime(new Date('2027-01-02T05:00:00Z'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByTestId('from')).toHaveText('2027-01-02')
    await expect(page.getByTestId('sub')).toHaveText('2 Jan')

    // Custom dates stay fixed when the day changes
    await page.clock.setFixedTime(new Date('2026-12-27T16:55:00Z'))
    await page.goto(`${harness.url}/?range=custom&from=2026-12-20&to=2026-12-24`)
    await page.clock.fastForward(10 * 60 * 1000)
    await expect(page.getByTestId('from')).toHaveText('2026-12-20')
    await expect(page.getByTestId('to')).toHaveText('2026-12-24')
  })

  test('handles keyboard open, Escape focus return, and arrow navigation @regression @a11y', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    const trigger = page.locator('.date-control-trigger')
    await trigger.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Choose dates' })
    await expect(dialog).toBeVisible()

    // Escape closes and returns focus to trigger
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()

    // Re-open with Enter, pick One day, move focus into calendar with Tab/arrows, and apply with Show
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'One day', exact: true }).focus()
    await page.keyboard.press('Enter')
    const dec27 = dialog.getByRole('button', { name: /December 27th, 2026|27 December 2026|December 27, 2026/i })
    await dec27.focus()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Enter')
    await dialog.getByRole('button', { name: 'Show' }).click()
    await expect(page.getByTestId('from')).toHaveText('2026-12-26')
    await expect(page.getByTestId('to')).toHaveText('2026-12-26')
  })

  test('aligns the 1st and last day under the right weekday header on desktop @regression', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })

    const checks = [
      // Month starting on Sunday (Nov 2026) and Tuesday (Dec 2026)
      { query: 'minDay=2024-01-01&range=custom&from=2026-11-23&to=2026-12-11', caption: 'November 2026', firstCol: 6, lastDay: '30', lastCol: 0 },
      { query: 'minDay=2024-01-01&range=custom&from=2026-11-23&to=2026-12-11', caption: 'December 2026', firstCol: 1, lastDay: '31', lastCol: 3 },
      // Month starting on Monday (June 2026)
      { query: 'minDay=2024-01-01&range=custom&from=2026-06-01&to=2026-06-30', caption: 'June 2026', firstCol: 0, lastDay: '30', lastCol: 1 },
      // February in a leap year (Feb 2024: 1st = Thursday, 29th = Thursday)
      { query: 'minDay=2024-01-01&range=custom&from=2024-02-01&to=2024-02-29', caption: 'February 2024', firstCol: 3, lastDay: '29', lastCol: 3 },
    ]

    for (const check of checks) {
      await page.goto(`${harness.url}/?${check.query}`)
      await page.locator('.date-control-trigger').click()
      const dialog = page.getByRole('dialog', { name: 'Choose dates' })
      const month = dialog.locator('.month').filter({ hasText: check.caption })
      await expect(month).toBeVisible()
      await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished)))

      const headerCenters = await month.locator('.weekday').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect()
          return r.left + r.width / 2
        }),
      )
      expect(headerCenters).toHaveLength(7)

      const firstCenter = await month.locator('.day_button').filter({ hasText: /^1$/ }).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.left + r.width / 2
      })
      const lastCenter = await month.locator('.day_button').filter({ hasText: new RegExp(`^${check.lastDay}$`) }).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.left + r.width / 2
      })

      expect(Math.abs(firstCenter - headerCenters[check.firstCol]), `${check.caption} day 1 center`).toBeLessThanOrEqual(2)
      expect(Math.abs(lastCenter - headerCenters[check.lastCol]), `${check.caption} day ${check.lastDay} center`).toBeLessThanOrEqual(2)

      // Check range endpoints sit in the right columns for Nov 23 (Mo) -> Dec 11 (Fr)
      if (check.caption === 'November 2026') {
        const startCenter = await month.locator('.day.range_start .day_button').evaluate((el) => {
          const r = el.getBoundingClientRect()
          return r.left + r.width / 2
        })
        expect(Math.abs(startCenter - headerCenters[0]), '23 Nov under Mo').toBeLessThanOrEqual(2)
      }
      if (check.caption === 'December 2026') {
        const endCenter = await month.locator('.day.range_end .day_button').evaluate((el) => {
          const r = el.getBoundingClientRect()
          return r.left + r.width / 2
        })
        expect(Math.abs(endCenter - headerCenters[4]), '11 Dec under Fr').toBeLessThanOrEqual(2)
      }
    }
  })

  test('updates highlighted days immediately on mode changes and custom picks @regression', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    await page.locator('.date-control-trigger').click()
    const dialog = page.getByRole('dialog', { name: 'Choose dates' })
    await expect(dialog).toBeVisible()

    // Initial Last 30 days highlight starts at 28 Nov and ends at 27 Dec
    await expect(dialog.locator('.day.range_start:not(.rdp-hidden) .day_button')).toHaveText('28')
    await expect(dialog.locator('.day.range_end:not(.rdp-hidden) .day_button')).toHaveText('27')

    // Switching to From and to clears the old highlight immediately
    await dialog.getByRole('button', { name: 'From and to', exact: true }).click()
    await expect(dialog.locator('.day:not(.rdp-hidden):is(.range_start, .range_end, .range_middle)')).toHaveCount(0)

    // Picking 1 Dec and 10 Dec highlights exactly 1 to 10 Dec (not 28 Nov to 10 Dec)
    await dialog.getByRole('button', { name: /December 1st, 2026|1 December 2026|December 1, 2026/i }).click()
    await dialog.getByRole('button', { name: /December 10th, 2026|10 December 2026|December 10, 2026/i }).click()
    await expect(dialog.locator('.day.range_start:not(.rdp-hidden) .day_button')).toHaveText('1')
    await expect(dialog.locator('.day.range_end:not(.rdp-hidden) .day_button')).toHaveText('10')
    await expect(dialog.locator('.day.range_middle:not(.rdp-hidden)')).toHaveCount(8)
    await expect(dialog.locator('.day.range_start:not(.rdp-hidden)')).toHaveCount(1)
    await expect(dialog.locator('.day.range_end:not(.rdp-hidden)')).toHaveCount(1)

    // Switching to One day clears the old range highlight
    await dialog.getByRole('button', { name: 'One day', exact: true }).click()
    await expect(dialog.locator('.day:not(.rdp-hidden):is(.selected, .range_start, .range_end, .range_middle)')).toHaveCount(0)

    // Picking 24 Dec highlights only 24 Dec
    await dialog.getByRole('button', { name: /December 24th, 2026|24 December 2026|December 24, 2026/i }).click()
    await expect(dialog.locator('.day.selected:not(.rdp-hidden) .day_button')).toHaveText('24')
    await expect(dialog.locator('.day.selected:not(.rdp-hidden)')).toHaveCount(1)

    // Switching back to From and to clears the single-day highlight
    await dialog.getByRole('button', { name: 'From and to', exact: true }).click()
    await expect(dialog.locator('.day:not(.rdp-hidden):is(.selected, .range_start, .range_end, .range_middle)')).toHaveCount(0)
  })

  test('passes accessibility checks closed and open in light and dark mode @regression @a11y', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    for (const theme of ['light', 'dark']) {
      await page.goto(`${harness.url}/?minDay=${MIN_DAY}&theme=${theme}`)
      const closedAxe = await new AxeBuilder({ page }).analyze()
      expect(closedAxe.violations, `${theme} closed`).toEqual([])

      await page.locator('.date-control-trigger').click()
      const dialog = page.getByRole('dialog', { name: 'Choose dates' })
      await expect(dialog).toBeVisible()
      await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished)))
      const openAxe = await new AxeBuilder({ page }).analyze()
      expect(openAxe.violations, `${theme} open`).toEqual([])
      await page.keyboard.press('Escape')
    }
  })
})

test.describe('DateRangeControl time zone', () => {
  test.use({ timezoneId: 'America/New_York', viewport: { width: 1440, height: 900 } })

  test('uses the reader time zone in bounds and footer label @regression', async ({ page }) => {
    // 2026-03-09 03:30Z is 2026-03-08 23:30 EDT in New York (still 8 March locally)
    await page.clock.install({ time: new Date('2026-03-09T03:30:00Z') })
    await page.goto(`${harness.url}/?range=today`)
    await expect(page.getByTestId('from')).toHaveText('2026-03-08')
    await expect(page.getByTestId('zone')).toHaveText('GMT-4')
    await page.locator('.date-control-trigger').click()
    await expect(page.getByRole('dialog', { name: 'Choose dates' })).toContainText('Your time, GMT-4')
  })
})

test.describe('DateRangeControl phone', () => {
  test.use({ timezoneId: 'Asia/Bangkok', viewport: { width: 390, height: 844 } })

  test('opens as a bottom sheet with list and calendar steps and no overflow @mobile @a11y', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    await page.locator('.date-control-trigger').click()
    const sheet = page.getByRole('dialog', { name: 'Choose dates' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: /Last 30 days/i })).toContainText('28 Nov to 27 Dec')
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)

    await sheet.getByRole('button', { name: 'From and to', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'From and to' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Back' })).toBeVisible()
    const colWidths = await page.locator('.date-control-calendar .weekday').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)))
    expect(colWidths).toHaveLength(7)
    expect(Math.max(...colWidths) - Math.min(...colWidths)).toBeLessThanOrEqual(2)
    await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished)))
    const axe = await new AxeBuilder({ page }).analyze()
    expect(axe.violations).toEqual([])

    await page.getByRole('button', { name: 'Back' }).click()
    await expect(page.getByRole('dialog', { name: 'Choose dates' })).toBeVisible()
  })

  test('aligns the 1st and last day under the right weekday header on phone @mobile', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })

    const checks = [
      { query: 'minDay=2024-01-01&range=custom&from=2026-11-01&to=2026-11-30', caption: 'November 2026', firstCol: 6, lastDay: '30', lastCol: 0 },
      { query: 'minDay=2024-01-01&range=custom&from=2026-12-01&to=2026-12-11', caption: 'December 2026', firstCol: 1, lastDay: '31', lastCol: 3 },
      { query: 'minDay=2024-01-01&range=custom&from=2026-06-01&to=2026-06-30', caption: 'June 2026', firstCol: 0, lastDay: '30', lastCol: 1 },
      { query: 'minDay=2024-01-01&range=custom&from=2024-02-01&to=2024-02-29', caption: 'February 2024', firstCol: 3, lastDay: '29', lastCol: 3 },
    ]

    for (const check of checks) {
      await page.goto(`${harness.url}/?${check.query}`)
      await page.locator('.date-control-trigger').click()
      await page.getByRole('dialog', { name: 'Choose dates' }).getByRole('button', { name: 'From and to', exact: true }).click()
      const sheet = page.getByRole('dialog', { name: 'From and to' })
      await expect(sheet).toBeVisible()
      const month = sheet.locator('.month').filter({ hasText: check.caption })
      await expect(month).toBeVisible()
      await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished)))

      const headerCenters = await month.locator('.weekday').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect()
          return r.left + r.width / 2
        }),
      )
      expect(headerCenters).toHaveLength(7)

      const firstCenter = await month.locator('.day_button').filter({ hasText: /^1$/ }).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.left + r.width / 2
      })
      const lastCenter = await month.locator('.day_button').filter({ hasText: new RegExp(`^${check.lastDay}$`) }).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.left + r.width / 2
      })

      expect(Math.abs(firstCenter - headerCenters[check.firstCol]), `${check.caption} day 1 center`).toBeLessThanOrEqual(2)
      expect(Math.abs(lastCenter - headerCenters[check.lastCol]), `${check.caption} day ${check.lastDay} center`).toBeLessThanOrEqual(2)
    }
  })
})

test.describe('DateRangeControl sideways phone', () => {
  test.use({ timezoneId: 'Asia/Bangkok', viewport: { width: 844, height: 390 }, hasTouch: true })

  test('keeps title, Close, Back, Cancel and Show reachable with scrolling at 844x390 @mobile', async ({ page }) => {
    await page.clock.install({ time: FIXED_TIME })
    await page.goto(`${harness.url}/?minDay=${MIN_DAY}`)

    await page.locator('.date-control-trigger').click()
    const listSheet = page.getByRole('dialog', { name: 'Choose dates' })
    await expect(listSheet).toBeVisible()
    await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished)))

    const checkInsideViewport = async (locator: ReturnType<typeof page.locator>, label: string) => {
      const box = await locator.boundingBox()
      expect(box, label).not.toBeNull()
      expect(box!.y, `${label} top`).toBeGreaterThanOrEqual(0)
      expect(box!.y + box!.height, `${label} bottom`).toBeLessThanOrEqual(390)
    }

    await checkInsideViewport(listSheet, 'list sheet')
    await checkInsideViewport(listSheet.getByText('Choose dates'), 'list title')
    await checkInsideViewport(listSheet.getByRole('button', { name: 'Close' }), 'list Close')

    // Scroll to reach From and to inside the list sheet
    const fromAndTo = listSheet.getByRole('button', { name: 'From and to', exact: true })
    await fromAndTo.scrollIntoViewIfNeeded()
    await fromAndTo.click()

    const calSheet = page.getByRole('dialog', { name: 'From and to' })
    await expect(calSheet).toBeVisible()
    await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished)))

    await checkInsideViewport(calSheet, 'calendar sheet')
    await checkInsideViewport(calSheet.getByRole('heading', { name: 'From and to' }), 'calendar title')
    await checkInsideViewport(calSheet.getByRole('button', { name: 'Back' }), 'calendar Back')
    await checkInsideViewport(calSheet.getByRole('button', { name: 'Close' }), 'calendar Close')
    await checkInsideViewport(calSheet.getByRole('button', { name: 'Cancel' }), 'calendar Cancel')
    await checkInsideViewport(calSheet.getByRole('button', { name: 'Show' }), 'calendar Show')

    // Month arrows and days are reachable via scrolling
    const prevArrow = calSheet.getByRole('button', { name: /previous month/i })
    await prevArrow.scrollIntoViewIfNeeded()
    await checkInsideViewport(prevArrow, 'previous month arrow')
  })
})
