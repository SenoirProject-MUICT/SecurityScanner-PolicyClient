import test from 'node:test'
import assert from 'node:assert/strict'
import process from 'node:process'
import {
  browserTimeZone,
  compareNames,
  compareText,
  dayGroup,
  decimalSeparator,
  formatCount,
  formatDateNumeric,
  formatDateTimeNumeric,
  formatDayMonth,
  formatDayMonthAutoYear,
  formatDayMonthYear,
  formatDayMonthYearUtc,
  formatDisjunction,
  formatFriendlyDateTime,
  formatFullDateTime,
  formatHourMinute,
  formatLongDate,
  formatLongDayMonthYear,
  formatMediumDateTime,
  formatMonthDay,
  formatMonthDayAutoYear,
  formatMonthDayAutoYearTime,
  formatMonthDayLongAutoYear,
  formatMonthDayYear,
  formatMonthDayYearTime,
  formatMonthLong,
  formatMonthShort,
  formatMonthYear,
  formatShortDateTime,
  formatTime,
  formatWeekdayLong,
  formatWeekdayShort,
  getLanguage,
  relativeTimeAuto,
  relativeTimeLong,
  relativeTimePlatform,
  relativeTimeShort,
  toDate,
} from './index.ts'

const NOW = '2026-12-27T14:00:00+07:00'
const TODAY = '2026-12-27T14:05:09+07:00'

function inZone(zone, run) {
  const previous = process.env.TZ
  process.env.TZ = zone
  try {
    return run()
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
}

test('the client reads English from one place', () => {
  assert.equal(getLanguage(), 'en')
})

test('dates match the old English output in Bangkok and UTC', () => {
  inZone('Asia/Bangkok', () => {
    assert.equal(formatMonthDay(TODAY), 'Dec 27')
    assert.equal(formatMonthDayYear(TODAY), 'Dec 27, 2026')
    assert.equal(formatMonthDayAutoYear(TODAY, new Date(TODAY)), 'Dec 27')
    assert.equal(formatMonthDayAutoYear('2025-12-27T14:05:09+07:00', new Date(TODAY)), 'Dec 27, 2025')
    assert.equal(formatMonthDayAutoYearTime(TODAY, new Date(TODAY)), 'Dec 27, 2:05 PM')
    assert.equal(formatMonthDayAutoYearTime('2025-12-27T14:05:09+07:00', new Date(TODAY)), 'Dec 27, 2025, 2:05 PM')
    assert.equal(formatMonthDayLongAutoYear(TODAY, new Date(TODAY)), 'December 27')
    assert.equal(formatMonthDayLongAutoYear('2025-12-27T14:05:09+07:00', new Date(TODAY)), 'December 27, 2025')
    assert.equal(formatDayMonth(TODAY), '27 Dec')
    assert.equal(formatDayMonthYear(TODAY), '27 Dec 2026')
    assert.equal(formatDayMonthAutoYear(TODAY, new Date(TODAY)), '27 Dec')
    assert.equal(formatDayMonthAutoYear('2025-12-27T14:05:09+07:00', new Date(TODAY)), '27 Dec 2025')
    assert.equal(formatLongDate(TODAY), 'December 27, 2026')
    assert.equal(formatLongDayMonthYear(TODAY), '27 December 2026')
    assert.equal(formatWeekdayShort(TODAY), 'Sun')
    assert.equal(formatWeekdayLong(TODAY), 'Sunday')
    assert.equal(formatMonthLong(TODAY), 'December')
    assert.equal(formatMonthShort(TODAY), 'Dec')
    assert.equal(formatMonthYear(TODAY), 'December 2026')
    assert.equal(formatDateNumeric(TODAY), '12/27/2026')
    assert.equal(formatTime(TODAY), '14:05')
    assert.equal(formatHourMinute(TODAY), '2:05 PM')
    assert.equal(formatShortDateTime(TODAY), 'Dec 27, 14:05')
    // Midnight is 00:05, never 24:05.
    assert.equal(formatTime('2026-12-27T00:05:00+07:00'), '00:05')
    assert.equal(formatShortDateTime('2026-12-27T00:05:00+07:00'), 'Dec 27, 00:05')
    assert.equal(formatFriendlyDateTime('2026-12-27T00:05:00+07:00', new Date('2026-12-27T14:00:00+07:00')), 'Today, 00:05')
    // Release dates say Sep, not Sept.
    assert.equal(formatDayMonth('2026-09-05T12:00:00Z'), '5 Sep')
    assert.equal(formatDayMonthYear('2026-09-05T12:00:00Z'), '5 Sep 2026')
    assert.equal(formatDayMonthAutoYear('2026-09-05T12:00:00Z', new Date('2026-12-27T14:00:00+07:00')), '5 Sep')
    assert.equal(formatLongDayMonthYear('2026-09-05T12:00:00Z'), '5 September 2026')
    assert.equal(formatMonthDayYearTime(TODAY), 'Dec 27, 2026, 2:05 PM')
    assert.equal(formatFullDateTime(TODAY), 'Dec 27, 2026, 02:05 PM')
    assert.equal(formatMediumDateTime(TODAY), 'Dec 27, 2026, 2:05 PM')
    assert.equal(formatDateTimeNumeric(TODAY), '12/27/2026, 2:05:09 PM')
    assert.equal(formatDayMonthYearUtc('2026-12-27T23:30:00Z'), '27 Dec 2026')
    assert.equal(formatDayMonthYear('2026-12-27T23:30:00Z'), '28 Dec 2026')
  })
  inZone('UTC', () => {
    assert.equal(formatMonthDayYear('2026-12-26T17:30:00Z'), 'Dec 26, 2026')
    assert.equal(formatTime(TODAY), '07:05')
    // Auto-year and time follow the reader's local year, like the old toLocaleString calls.
    assert.equal(formatMonthDayAutoYearTime('2026-12-31T17:30:00Z', new Date('2026-12-31T17:30:00Z')), 'Dec 31, 5:30 PM')
    assert.equal(formatMonthDayLongAutoYear('2026-12-31T17:30:00Z', new Date('2026-12-31T17:30:00Z')), 'December 31')
    assert.equal(formatDateNumeric('2026-12-26T17:30:00Z'), '12/26/2026')
    assert.equal(formatTime('2026-12-27T00:05:00Z'), '00:05')
    assert.equal(formatShortDateTime('2026-12-27T00:05:00Z'), 'Dec 27, 00:05')
  })
  inZone('Asia/Bangkok', () => {
    assert.equal(formatMonthDayYear('2026-12-26T17:30:00Z'), 'Dec 27, 2026')
    assert.equal(formatMonthDayAutoYearTime('2026-12-31T17:30:00Z', new Date('2026-12-31T17:30:00Z')), 'Jan 1, 12:30 AM')
  })
  assert.equal(formatMonthDayYear('not a date'), '')
  assert.equal(toDate('not a date'), null)
  assert.equal(typeof browserTimeZone(), 'string')
})

test('relative times keep each existing wording and timezone', () => {
  inZone('Asia/Bangkok', () => {
    const now = new Date(NOW)
    assert.equal(relativeTimeShort('2026-12-27T13:59:30+07:00', now), 'Just now')
    assert.equal(relativeTimeShort('2026-12-27T13:56:00+07:00', now), '4 min ago')
    assert.equal(relativeTimeShort('2026-12-27T12:00:00+07:00', now), '2 h ago')
    assert.equal(relativeTimeShort('2026-12-26T20:00:00+07:00', now), 'Yesterday')
    assert.equal(relativeTimeShort('2026-12-24T14:00:00+07:00', now), 'Thu')
    assert.equal(relativeTimeShort('2026-12-17T14:00:00+07:00', now), 'Dec 17')
    assert.equal(relativeTimeShort('2025-12-17T14:00:00+07:00', now), 'Dec 17, 2025')

    assert.equal(relativeTimeLong('2026-12-27T13:59:30+07:00', now), 'just now')
    assert.equal(relativeTimeLong('2026-12-27T13:59:00+07:00', now), '1 minute ago')
    assert.equal(relativeTimeLong('2026-12-27T13:56:00+07:00', now), '4 minutes ago')
    assert.equal(relativeTimeLong('2026-12-27T12:00:00+07:00', now), '2 hours ago')
    assert.equal(relativeTimeLong('2026-12-26T12:00:00+07:00', now), 'yesterday')
    assert.equal(relativeTimeLong('2026-12-22T14:00:00+07:00', now), '5 days ago')
    assert.equal(relativeTimeLong('2026-12-17T14:00:00+07:00', now), 'Dec 17, 2026')

    assert.equal(relativeTimeAuto('2026-12-27T13:58:30+07:00', now), '1 minute ago')
    assert.equal(relativeTimeAuto('2026-12-27T12:00:00+07:00', now), '2 hours ago')
    assert.equal(relativeTimeAuto('2026-12-26T14:00:00+07:00', now), 'yesterday')
    assert.equal(relativeTimeAuto('2026-12-24T14:00:00+07:00', now), '3 days ago')
    assert.equal(relativeTimeAuto('2026-12-17T14:00:00+07:00', now), 'Dec 17')
    assert.equal(relativeTimeAuto('2025-12-17T14:00:00+07:00', now), 'Dec 17, 2025')

    assert.equal(relativeTimePlatform('2026-12-27T13:59:30+07:00', now), 'Just now')
    assert.equal(relativeTimePlatform('2026-12-27T13:56:00+07:00', now), '4 minutes ago')
    assert.equal(relativeTimePlatform('2026-12-27T12:00:00+07:00', now), '2 hours ago')
    assert.equal(relativeTimePlatform('2026-12-26T12:00:00+07:00', now), 'Yesterday, 12:00')
    assert.equal(relativeTimePlatform('2026-12-17T14:00:00+07:00', now), 'Dec 17, 14:00')
    assert.equal(relativeTimePlatform(null, now), 'Never')

    assert.equal(formatFriendlyDateTime('2026-12-27T14:05:09+07:00', now), 'Today, 14:05')
    assert.equal(formatFriendlyDateTime('2026-12-26T12:00:00+07:00', now), 'Yesterday, 12:00')
    assert.equal(formatFriendlyDateTime('2026-12-17T14:00:00+07:00', now), 'Dec 17, 14:00')
    assert.equal(formatFriendlyDateTime('2026-12-28T09:00:00+07:00', now), 'Dec 28, 09:00')
    assert.equal(dayGroup('2026-12-27T12:00:00+07:00', now), 'Today')
    assert.equal(dayGroup('2026-12-26T12:00:00+07:00', now), 'Yesterday')
    assert.equal(dayGroup('2026-12-24T12:00:00+07:00', now), 'Earlier')
  })
  inZone('UTC', () => {
    const now = new Date('2026-12-27T07:00:00Z')
    assert.equal(relativeTimeShort('2026-12-26T05:00:00Z', now), 'Yesterday')
    assert.equal(relativeTimeLong('2026-12-26T05:00:00Z', now), 'yesterday')
    assert.equal(relativeTimeShort('2026-12-26T20:00:00Z', now), 'Yesterday')
    assert.equal(relativeTimeShort('2026-12-27T05:00:00Z', now), '2 h ago')
  })
})

test('numbers and lists match the old English output', () => {
  assert.equal(formatCount(1234567), '1,234,567')
  assert.equal(formatCount(0), '0')
  assert.equal(decimalSeparator(), '.')
  assert.equal(formatDisjunction(['Sam', 'Ana', 'Lee']), 'Sam, Ana, or Lee')
})

test('sorting is shared: names ignore case and order numbers', () => {
  const names = ['Policy 10', 'policy 2', 'Policy 1']
  assert.deepEqual([...names].sort(compareNames), ['Policy 1', 'policy 2', 'Policy 10'])
  const dates = ['2026-12-27T10:00:00Z', '2026-12-27T09:00:00Z']
  assert.deepEqual([...dates].sort(compareText), ['2026-12-27T09:00:00Z', '2026-12-27T10:00:00Z'])
  assert.equal(compareText('a', 'b') < 0, true)
})
