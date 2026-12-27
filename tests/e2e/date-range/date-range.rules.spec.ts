import { expect, test } from '@playwright/test'
import {
  MAX_RANGE_DAYS,
  addDays,
  chartRangeError,
  dayDiff,
  dayHeading,
  daysInRange,
  formatClock,
  formatExact,
  formatRangeWords,
  localDayKey,
  previousRange,
  rangeBounds,
  rangeError,
  readChartRange,
  resolveChartRange,
  writeChartRange,
  zoneName,
} from '../../../apps/client/src/libs/dates/index.ts'
import { inZone } from '../support/zone'

// Pure checks of the shared date rules; no browser. The process time zone stands for the reader's.

test.describe('Shared date rules in Asia/Bangkok', () => {
  test('audit log helpers stay intact @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-26T03:00:00Z')
    expect(rangeBounds('today', '', '', new Date('2026-12-25T16:59:59Z'))).toEqual({
      from: '2026-12-24T17:00:00.000Z',
      to: '2026-12-25T17:00:00.000Z',
    })
    expect(rangeBounds('7d', '', '', now)).toEqual({
      from: '2026-12-19T17:00:00.000Z',
      to: '2026-12-26T17:00:00.000Z',
    })
    expect(rangeBounds('30d', '', '', now)).toEqual({
      from: '2026-11-26T17:00:00.000Z',
      to: '2026-12-26T17:00:00.000Z',
    })
    expect(rangeBounds('90d', '', '', now)).toEqual({
      from: '2026-09-27T17:00:00.000Z',
      to: '2026-12-26T17:00:00.000Z',
    })
    expect(rangeBounds('1y', '', '', now)).toEqual({
      from: '2025-12-26T17:00:00.000Z',
      to: '2026-12-26T17:00:00.000Z',
    })
    expect(rangeError('2026-12-02', '2026-12-01')).toBe('Choose a day on or after From.')
    expect(rangeError('2026-12-02', '2026-12-02')).toBeNull()
    expect(localDayKey(new Date('2026-12-25T17:00:00Z'))).toBe('2026-12-26')
    expect(dayHeading('2026-12-26', now)).toEqual({ title: 'Today', date: '26 December' })
    expect(formatClock('2026-12-26T07:05:41Z')).toBe('14:05')
    expect(zoneName(new Date('2026-12-26T07:05:41Z'))).toBe('GMT+7')
    expect(formatExact('2026-12-26T07:05:41Z')).toEqual({
      local: 'Saturday 26 December 2026, 14:05:41',
      zone: 'GMT+7',
      utc: '07:05:41 UTC',
    })
  }))

  test('computes day differences, additions, and inclusive day counts @regression', () => inZone('Asia/Bangkok', () => {
    expect(dayDiff('2026-12-01', '2026-12-01')).toBe(0)
    expect(dayDiff('2026-11-23', '2026-12-11')).toBe(18)
    expect(daysInRange('2026-11-23', '2026-12-11')).toBe(19)
    expect(daysInRange('2026-12-24', '2026-12-24')).toBe(1)
    expect(daysInRange('2026-12-12', '2026-12-11')).toBeNull()
    expect(daysInRange('2026-02-30', '2026-03-01')).toBeNull()
    expect(addDays('2026-12-27', -29)).toBe('2026-11-28')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01')
  }))

  test('enforces the 1 year (366 day) limit including leap years @regression', () => {
    expect(MAX_RANGE_DAYS).toBe(366)
    expect(daysInRange('2024-01-01', '2024-12-31')).toBe(366)
    expect(chartRangeError('2024-01-01', '2024-12-31')).toBeNull()
    expect(daysInRange('2024-01-01', '2025-01-01')).toBe(367)
    expect(chartRangeError('2024-01-01', '2025-01-01')).toBe('Choose 1 year (366 days) or less.')
    expect(chartRangeError('2026-12-10', '2026-12-09')).toBe('Choose a day on or after From.')
    expect(chartRangeError('2026-12-20', '2026-12-28', { maxDay: '2026-12-27' })).toBe('Choose a day up to today.')
  })

  test('computes the same number of days before and hides it for 1 day or before start @regression', () => {
    expect(previousRange('2026-11-28', '2026-12-27')).toEqual({ from: '2026-10-29', to: '2026-11-27' })
    expect(previousRange('2026-11-23', '2026-12-11')).toEqual({ from: '2026-11-04', to: '2026-11-22' })
    expect(previousRange('2026-12-24', '2026-12-24')).toBeNull()
    expect(previousRange('2026-11-28', '2026-12-27', '2026-11-01')).toBeNull()
    expect(previousRange('2026-11-28', '2026-12-27', '2026-10-29')).toEqual({ from: '2026-10-29', to: '2026-11-27' })
  })

  test('words ranges concisely with year only when different from today @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-27T05:00:00Z')
    expect(formatRangeWords('2026-12-24', '2026-12-24', now)).toBe('24 Dec')
    expect(formatRangeWords('2026-12-21', '2026-12-27', now)).toBe('21 to 27 Dec')
    expect(formatRangeWords('2026-11-23', '2026-12-11', now)).toBe('23 Nov to 11 Dec')
    expect(formatRangeWords('2025-12-28', '2026-12-27', now)).toBe('28 Dec 2025 to 27 Dec')
    expect(formatRangeWords('2025-12-01', '2025-12-10', now)).toBe('1 to 10 Dec 2025')
  }))

  test('resolves presets, one day, custom range, buckets, and workspace start bounds @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-27T05:00:00Z')
    const startDay = '2026-03-12'

    const preset30 = resolveChartRange({ range: '30d', from: '', to: '' }, now, startDay)
    expect(preset30.from).toBe('2026-11-28')
    expect(preset30.to).toBe('2026-12-27')
    expect(preset30.days).toBe(30)
    expect(preset30.label).toBe('Last 30 days')
    expect(preset30.sub).toBe('28 Nov to 27 Dec')
    expect(preset30.previous).toEqual({ from: '2026-10-29', to: '2026-11-27' })
    expect(preset30.bucket).toBe('day')
    expect(preset30.cut).toBe(false)
    expect(preset30.none).toBe(false)
    expect(preset30.zone).toBe('GMT+7')

    const oneDay = resolveChartRange({ range: 'custom', from: '2026-12-24', to: '2026-12-24' }, now, startDay)
    expect(oneDay.days).toBe(1)
    expect(oneDay.label).toBe('Thu 24 Dec')
    expect(oneDay.sub).toBe('1 day')
    expect(oneDay.previous).toBeNull()
    expect(oneDay.bucket).toBe('hour')

    const fourMonths = resolveChartRange({ range: 'custom', from: '2026-06-01', to: '2026-09-30' }, now, startDay)
    expect(fourMonths.bucket).toBe('week')
    expect(fourMonths.previous).toBeNull()

    const year = resolveChartRange({ range: '1y', from: '', to: '' }, now, startDay)
    expect(year.days).toBe(365)
    expect(year.cut).toBe(true)
    expect(year.effectiveFrom).toBe(startDay)
    expect(year.when).toBe('12 Mar to 27 Dec')
    expect(year.bucket).toBe('month')
    expect(year.previous).toBeNull()

    const beforeStart = resolveChartRange({ range: 'custom', from: '2026-01-01', to: '2026-01-31' }, now, startDay)
    expect(beforeStart.none).toBe(true)
    expect(beforeStart.when).toBe('1 to 31 Jan')
  }))
})

test.describe('Shared date rules across daylight saving', () => {
  test('counts calendar days across spring forward and fall back in America/New_York @regression', () => inZone('America/New_York', () => {
    const springNow = new Date('2026-03-10T04:30:00Z')
    expect(rangeBounds('7d', '', '', springNow)).toEqual({
      from: '2026-03-04T05:00:00.000Z',
      to: '2026-03-11T04:00:00.000Z',
    })
    const fallResolved = resolveChartRange({ range: 'custom', from: '2026-11-01', to: '2026-11-01' }, new Date('2026-11-02T12:00:00Z'))
    expect(fallResolved.bounds).toEqual({
      from: '2026-11-01T04:00:00.000Z',
      to: '2026-11-02T05:00:00.000Z',
    })
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09')
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02')
  }))

  test('starts a day with skipped midnight at its first hour in America/Santiago @regression', () => inZone('America/Santiago', () => {
    const resolved = resolveChartRange({ range: 'custom', from: '2026-09-06', to: '2026-09-06' }, new Date('2026-12-26T12:00:00Z'))
    expect(resolved.bounds).toEqual({
      from: '2026-09-06T04:00:00.000Z',
      to: '2026-09-07T03:00:00.000Z',
    })
  }))
})

test.describe('Chart date selection in the address', () => {
  const now = new Date('2026-12-27T05:00:00Z')

  test('defaults to last 30 days and reads/writes presets and custom dates @regression', () => inZone('Asia/Bangkok', () => {
    expect(readChartRange(new URLSearchParams(''), now)).toEqual({ range: '30d', from: '', to: '' })
    expect(readChartRange(new URLSearchParams('range=90d'), now)).toEqual({ range: '90d', from: '', to: '' })
    expect(readChartRange(new URLSearchParams('range=1y'), now)).toEqual({ range: '1y', from: '', to: '' })
    expect(readChartRange(new URLSearchParams('range=custom&from=2026-11-23&to=2026-12-11'), now)).toEqual({
      range: 'custom',
      from: '2026-11-23',
      to: '2026-12-11',
    })
    expect(readChartRange(new URLSearchParams('range=custom&from=2026-12-24&to=2026-12-24'), now)).toEqual({
      range: 'custom',
      from: '2026-12-24',
      to: '2026-12-24',
    })
    // Preserves unrelated query params and removes stale from/to for presets.
    const existing = new URLSearchParams('repo=support-skills&from=2026-11-01&to=2026-11-10&range=custom')
    expect(writeChartRange({ range: '7d', from: '', to: '' }, existing).toString()).toBe('repo=support-skills&range=7d')
    expect(writeChartRange({ range: 'custom', from: '2026-11-23', to: '2026-12-11' }, new URLSearchParams('repo=hr')).toString())
      .toBe('repo=hr&range=custom&from=2026-11-23&to=2026-12-11')
  }))

  test('falls back safely to last 30 days on any wrong address @regression', () => inZone('Asia/Bangkok', () => {
    const fallback = { range: '30d', from: '', to: '' }
    const bad = [
      'range=forever',
      'range=custom',
      'range=custom&from=2026-12-01',
      'range=custom&to=2026-12-01',
      'range=custom&from=2026-02-30&to=2026-03-01',
      'range=custom&from=2026-12-11&to=2026-11-23',
      'range=custom&from=2025-01-01&to=2026-02-01', // > 366 days
      'range=custom&from=2026-12-27&to=2026-12-28', // future
      'range=custom&from=yesterday&to=today',
    ]
    for (const query of bad) {
      expect(readChartRange(new URLSearchParams(query), now), query).toEqual(fallback)
    }
    // A valid old link before workspace start still opens so the page can show "before started".
    expect(readChartRange(new URLSearchParams('range=custom&from=2026-01-01&to=2026-01-31'), now)).toEqual({
      range: 'custom',
      from: '2026-01-01',
      to: '2026-01-31',
    })
  }))
})
