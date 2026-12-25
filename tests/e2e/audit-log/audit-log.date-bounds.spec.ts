import { expect, test } from '@playwright/test'
import { dayHeading, formatClock, formatExact, localDayKey, rangeBounds, rangeError, zoneName } from '../../../apps/client/src/libs/audit-log/dates'
import { apiQuery, rangeLabel, readFilters, writeFilters } from '../../../apps/client/src/libs/audit-log/filters'

// Pure checks of the time ranges; no browser. The process time zone stands for the reader's.

function inZone<Result>(zone: string, run: () => Result): Result {
  const before = process.env.TZ
  process.env.TZ = zone
  try { return run() } finally {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  }
}

test.describe('Audit log dates in Asia/Bangkok', () => {
  test('Today starts at local midnight and ends before the next one @regression', () => inZone('Asia/Bangkok', () => {
    // One second before and after midnight in Bangkok, which is 17:00 UTC.
    expect(rangeBounds('today', '', '', new Date('2026-12-25T16:59:59Z'))).toEqual({ from: '2026-12-24T17:00:00.000Z', to: '2026-12-25T17:00:00.000Z' })
    expect(rangeBounds('today', '', '', new Date('2026-12-25T17:00:00Z'))).toEqual({ from: '2026-12-25T17:00:00.000Z', to: '2026-12-26T17:00:00.000Z' })
  }))

  test('Last 7 and Last 30 days count today as one of them @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-26T03:00:00Z')
    expect(rangeBounds('7d', '', '', now)).toEqual({ from: '2026-12-19T17:00:00.000Z', to: '2026-12-26T17:00:00.000Z' })
    expect(rangeBounds('30d', '', '', now)).toEqual({ from: '2026-11-26T17:00:00.000Z', to: '2026-12-26T17:00:00.000Z' })
  }))

  test('chosen dates include both days, and either one may be left out @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-26T03:00:00Z')
    expect(rangeBounds('custom', '2026-12-01', '2026-12-01', now)).toEqual({ from: '2026-11-30T17:00:00.000Z', to: '2026-12-01T17:00:00.000Z' })
    expect(rangeBounds('custom', '2026-12-31', '', now)).toEqual({ from: '2026-12-30T17:00:00.000Z' })
    expect(rangeBounds('custom', '', '2026-12-31', now)).toEqual({ to: '2026-12-31T17:00:00.000Z' })
    expect(rangeBounds('any', '2026-12-01', '2026-12-02', now)).toEqual({})
  }))

  test('a To date before the From date is an error @regression', () => {
    expect(rangeError('2026-12-02', '2026-12-01')).toBe('Choose a day on or after From.')
    expect(rangeError('2026-12-02', '2026-12-02')).toBeNull()
    expect(rangeError('', '2026-12-01')).toBeNull()
  })

  test('an entry belongs to the day it happened on for the reader @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-26T03:00:00Z')
    expect(localDayKey(new Date('2026-12-25T16:59:59Z'))).toBe('2026-12-25')
    expect(localDayKey(new Date('2026-12-25T17:00:00Z'))).toBe('2026-12-26')
    expect(dayHeading('2026-12-26', now)).toEqual({ title: 'Today', date: '26 December' })
    expect(dayHeading('2026-12-25', now)).toEqual({ title: 'Yesterday', date: '25 December' })
    expect(dayHeading('2026-12-21', now)).toEqual({ title: 'Monday', date: '21 December' })
    expect(dayHeading('2025-12-31', now)).toEqual({ title: 'Wednesday', date: '31 December 2025' })
    expect(formatClock('2026-12-26T07:05:41Z')).toBe('14:05')
    expect(zoneName(new Date('2026-12-26T07:05:41Z'))).toBe('GMT+7')
    expect(formatExact('2026-12-26T07:05:41Z')).toEqual({ local: 'Saturday 26 December 2026, 14:05:41', zone: 'GMT+7', utc: '07:05:41 UTC' })
    // The UTC day is named when it is not the reader's day.
    expect(formatExact('2026-12-25T19:00:00Z').utc).toBe('25 December, 19:00:00 UTC')
  }))
})

test.describe('Audit log dates with daylight saving', () => {
  test('a day is 23 or 25 hours long when the clocks change @regression', () => inZone('America/New_York', () => {
    const now = new Date('2026-12-26T12:00:00Z')
    // Clocks go forward on 8 March 2026 and back on 1 November 2026.
    expect(rangeBounds('custom', '2026-03-08', '2026-03-08', now)).toEqual({ from: '2026-03-08T05:00:00.000Z', to: '2026-03-09T04:00:00.000Z' })
    expect(rangeBounds('custom', '2026-11-01', '2026-11-01', now)).toEqual({ from: '2026-11-01T04:00:00.000Z', to: '2026-11-02T05:00:00.000Z' })
  }))

  test('Last 7 days counts calendar days across the change, not 24 hour blocks @regression', () => inZone('America/New_York', () => {
    // 00:30 on 10 March: seven times 24 hours back would land on 3 March at 23:30.
    expect(rangeBounds('7d', '', '', new Date('2026-03-10T04:30:00Z'))).toEqual({ from: '2026-03-04T05:00:00.000Z', to: '2026-03-11T04:00:00.000Z' })
  }))

  test('a day whose midnight is skipped starts at its first hour @regression', () => inZone('America/Santiago', () => {
    // Chile moves from 00:00 to 01:00 on 6 September 2026.
    const bounds = rangeBounds('custom', '2026-09-06', '2026-09-06', new Date('2026-12-26T12:00:00Z'))
    expect(bounds).toEqual({ from: '2026-09-06T04:00:00.000Z', to: '2026-09-07T03:00:00.000Z' })
  }))
})

test.describe('Audit log filters in the address', () => {
  const read = (query: string) => readFilters(new URLSearchParams(query))

  test('reads and writes every filter @regression', () => {
    const query = 'category=policies&actor_id=abc&q=secrets&range=custom&from=2026-12-01&to=2026-12-05'
    expect(read(query)).toEqual({ category: 'policies', actorId: 'abc', q: 'secrets', range: 'custom', from: '2026-12-01', to: '2026-12-05' })
    expect(writeFilters(read(query)).toString()).toBe(query)
    expect(writeFilters(read('')).toString()).toBe('')
  })

  test('drops values the page cannot use @regression', () => {
    expect(writeFilters(read('category=drop-table&range=forever&from=yesterday&actor_id=')).toString()).toBe('')
    expect(read('range=custom&from=2026-02-30&to=2026-13-01').range).toBe('any')
    expect(read('range=custom&from=2026-12-05&to=2026-12-01').range).toBe('any')
    expect(read(`q=${'a'.repeat(200)}`).q).toHaveLength(100)
  })

  test('words the chosen dates, naming the year only when it is not this one @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-26T03:00:00Z')
    const label = (query: string) => rangeLabel(read(`range=custom&${query}`), now)
    expect(label('from=2026-12-18&to=2026-12-24')).toBe('18 Dec to 24 Dec')
    expect(label('from=2026-12-18')).toBe('From 18 Dec')
    expect(label('to=2026-12-24')).toBe('Up to 24 Dec')
    expect(label('from=2026-12-18&to=2026-12-18')).toBe('18 Dec')
    expect(label('from=2025-12-30&to=2026-01-02')).toBe('30 Dec 2025 to 2 Jan')
  }))

  test('sends a search from two characters on, and the range as times @regression', () => inZone('Asia/Bangkok', () => {
    const now = new Date('2026-12-26T03:00:00Z')
    expect(apiQuery(read('q=a'), now)).toEqual({})
    expect(apiQuery(read('q=%20ab%20&category=labels&actor_id=u1&range=today'), now)).toEqual({ q: 'ab', category: 'labels', actor_id: 'u1', from: '2026-12-25T17:00:00.000Z', to: '2026-12-26T17:00:00.000Z' })
  }))
})
