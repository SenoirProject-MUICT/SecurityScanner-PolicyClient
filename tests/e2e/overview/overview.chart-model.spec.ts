import { test } from '../support/fixtures'
import { expect } from '@playwright/test'
import { ACTIVITY_CATEGORIES, buildActivityModel, type ActivityEventLike } from '../../../apps/client/src/pages/overview/activity-model'

const NOW = new Date(2026, 11, 14, 18, 0, 0) // Mon 14 Dec 2026, local time.

function at(dayOffset: number, type: ActivityEventLike['type'], hour = 10): ActivityEventLike {
  const date = new Date(NOW)
  date.setDate(NOW.getDate() - dayOffset)
  date.setHours(hour, 0, 0, 0)
  return { type, occurredAt: date.toISOString() }
}

test.describe('overview activity model', () => {
  test('groups activity into status categories for each day', () => {
    const events: ActivityEventLike[] = [
      at(0, 'added'),
      at(0, 'added'),
      at(0, 'draft'),
      at(0, 'removed'),
      at(0, 'removed'),
      at(1, 'draft'),
      at(3, 'scheduled'),
    ]
    const model = buildActivityModel(events, { rangeDays: 7, now: NOW })

    expect(model.days).toHaveLength(7)
    expect(ACTIVITY_CATEGORIES).toEqual(['active', 'draft', 'scheduled', 'inactive'])
    const today = model.days[6]
    expect(today.fullLabel).toBe('Mon 14 Dec')
    expect(today.key).toBe('2026-12-14')
    expect(today.counts).toEqual({ active: 2, draft: 1, scheduled: 0, inactive: 2 })
    expect(today.total).toBe(5)
    expect(today.accessibleLabel).toBe('Mon 14 Dec: 5 changes: 2 active, 1 draft, 2 inactive')

    const yesterday = model.days[5]
    expect(yesterday.counts.draft).toBe(1)
    expect(yesterday.accessibleLabel).toBe('Sun 13 Dec: 1 change: 1 draft')

    // A day with no changes still appears, so the period has one bar per day.
    const emptyDay = model.days[4]
    expect(emptyDay.total).toBe(0)
    expect(emptyDay.accessibleLabel).toBe('Sat 12 Dec: 0 changes')

    const scheduledDay = model.days[3]
    expect(scheduledDay.counts).toEqual({ active: 0, draft: 0, scheduled: 1, inactive: 0 })
  })

  test('totals each category, finds the busiest day and compares with the period before', () => {
    const events: ActivityEventLike[] = [
      at(0, 'added'),
      at(0, 'draft'),
      at(1, 'removed'),
      at(2, 'added'),
      at(2, 'added'),
      at(8, 'added'),
      at(9, 'removed'),
    ]
    const model = buildActivityModel(events, { rangeDays: 7, now: NOW })

    expect(model.totals).toEqual({ active: 3, draft: 1, scheduled: 0, inactive: 1 })
    expect(model.total).toBe(5)
    expect(model.previousTotal).toBe(2)
    expect(model.delta).toBe(3)
    // First day that reaches the maximum, earliest first.
    expect(model.busiest?.fullLabel).toBe('Sat 12 Dec')
    expect(model.busiest?.total).toBe(2)
  })

  test('boundaries: events outside the window are ignored and 30/90 day periods line up', () => {
    const events: ActivityEventLike[] = [at(0, 'added'), at(29, 'draft'), at(30, 'removed'), at(7, 'scheduled')]
    const month = buildActivityModel(events, { rangeDays: 30, now: NOW })
    expect(month.days).toHaveLength(30)
    expect(month.days[0].key).toBe('2026-11-15')
    expect(month.days[29].key).toBe('2026-12-14')
    expect(month.total).toBe(3) // today, 29 days ago, 7 days ago; the 30-day-old event is in the previous period.
    expect(month.previousTotal).toBe(1)
    expect(month.delta).toBe(2)

    const quarter = buildActivityModel(events, { rangeDays: 90, now: NOW })
    expect(quarter.days).toHaveLength(90)
    expect(quarter.total).toBe(4)
    expect(quarter.days[0].axisLabel).toBe('16 Sep')
  })

  test('an empty period has no busiest day and no delta', () => {
    const model = buildActivityModel([], { rangeDays: 7, now: NOW })
    expect(model.total).toBe(0)
    expect(model.previousTotal).toBe(0)
    expect(model.delta).toBe(0)
    expect(model.busiest).toBeNull()
    expect(model.totals).toEqual({ active: 0, draft: 0, scheduled: 0, inactive: 0 })
    expect(model.days.every((day) => day.total === 0)).toBe(true)
  })
})
