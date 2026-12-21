import { createScheduledPolicy, currentMonthActiveDays, currentMonthSingleWeekDays } from '../support/app'
import { expect, test } from '../support/fixtures'

/** Zero-based Sunday–Saturday week row index in PolicySchedule for a day of the given month. */
function calendarWeekRow(year: number, month: number, day: number) {
  const firstWeekday = new Date(year, month, 1).getDay()
  return Math.floor((firstWeekday + day - 1) / 7)
}

test.describe('policies calendar range helpers', () => {
  test('currentMonthActiveDays includes today and stays inside one Sunday–Saturday week row for every day @regression', () => {
    // Explicit weekend and month-edge cases.
    expect(currentMonthActiveDays(new Date(2026, 11, 19))).toEqual([18, 19]) // Sat 2026-12-19
    expect(currentMonthActiveDays(new Date(2026, 11, 20))).toEqual([20, 21]) // Sun 2026-12-20
    expect(currentMonthActiveDays(new Date(2026, 11, 15))).toEqual([14, 16]) // Tue 2026-12-15
    expect(currentMonthActiveDays(new Date(2026, 7, 1))).toEqual([1, 1]) // Sat the 1st (2026-08-01)
    expect(currentMonthActiveDays(new Date(2026, 4, 31))).toEqual([31, 31]) // Sun the 31st (2026-05-31)
    expect(currentMonthActiveDays(new Date(2026, 5, 1))).toEqual([1, 2]) // Mon the 1st (2026-06-01)
    expect(currentMonthActiveDays(new Date(2026, 6, 31))).toEqual([30, 31]) // Fri the 31st (2026-07-31)
    expect(currentMonthActiveDays(new Date(2028, 1, 29))).toEqual([28, 29]) // Leap day Tue 2028-02-29

    // Exhaustive check across 2024–2030 (covers leap/non-leap years and all starting weekdays).
    for (let year = 2024; year <= 2030; year++) {
      for (let month = 0; month < 12; month++) {
        const lastDay = new Date(year, month + 1, 0).getDate()
        for (let day = 1; day <= lastDay; day++) {
          const date = new Date(year, month, day)
          const [fromDay, untilDay] = currentMonthActiveDays(date)
          const todayRow = calendarWeekRow(year, month, day)

          expect(fromDay, `${year}-${month + 1}-${day} fromDay >= 1`).toBeGreaterThanOrEqual(1)
          expect(fromDay, `${year}-${month + 1}-${day} fromDay <= today`).toBeLessThanOrEqual(day)
          expect(untilDay, `${year}-${month + 1}-${day} untilDay >= today`).toBeGreaterThanOrEqual(day)
          expect(untilDay, `${year}-${month + 1}-${day} untilDay <= lastDay`).toBeLessThanOrEqual(lastDay)
          expect(calendarWeekRow(year, month, fromDay), `${year}-${month + 1}-${day} fromDay week row`).toBe(todayRow)
          expect(calendarWeekRow(year, month, untilDay), `${year}-${month + 1}-${day} untilDay week row`).toBe(todayRow)
        }
      }
    }
  })

  test('currentMonthSingleWeekDays picks a 3-day range inside one week row for every month @regression', () => {
    // Months where hardcoded 10..12 crossed Saturday -> Sunday (Apr 2026 starts Wed, Oct 2026 starts Thu).
    expect(currentMonthSingleWeekDays(new Date(2026, 3, 1))).toEqual([12, 14])
    expect(currentMonthSingleWeekDays(new Date(2026, 9, 1))).toEqual([11, 13])

    for (let year = 2024; year <= 2030; year++) {
      for (let month = 0; month < 12; month++) {
        const lastDay = new Date(year, month + 1, 0).getDate()
        const [fromDay, untilDay] = currentMonthSingleWeekDays(new Date(year, month, 1))

        expect(fromDay).toBeGreaterThanOrEqual(1)
        expect(untilDay).toBe(fromDay + 2)
        expect(untilDay).toBeLessThanOrEqual(lastDay)
        expect(calendarWeekRow(year, month, fromDay)).toBe(calendarWeekRow(year, month, untilDay))
      }
    }
  })

  test('a 1-day active range creates an active policy with a single calendar bar @regression', async ({ team }) => {
    const admin = await team.as('admin')
    const today = new Date().getDate()
    await createScheduledPolicy(admin, team, 'One-day schedule', today, today)

    await admin.goto(`/${team.workspaceId}/policies?view=calendar&status=active`)
    await expect(admin.getByRole('region', { name: /^Policy calendar for / })).toBeVisible()
    const bar = admin.getByRole('button', { name: /^One-day schedule, active, .*Show schedule details$/ })
    await expect(bar).toBeVisible()
  })

  test('a 1-day active range works through the phone date sheet with a single calendar bar @mobile @regression', async ({ team }) => {
    const admin = await team.as('admin')
    const today = new Date().getDate()
    await admin.setViewportSize({ width: 390, height: 844 })
    await createScheduledPolicy(admin, team, 'Phone one-day schedule', today, today)

    await admin.goto(`/${team.workspaceId}/policies?view=calendar&status=active`)
    await expect(admin.getByRole('region', { name: /^Policy calendar for / })).toBeVisible()
    const bar = admin.getByRole('button', { name: /^Phone one-day schedule, active, .*Show schedule details$/ })
    await expect(bar).toBeVisible()
  })
})
