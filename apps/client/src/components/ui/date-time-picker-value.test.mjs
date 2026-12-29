import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PICKER_TIME,
  HOUR_OPTIONS,
  MINUTE_OPTIONS,
  applyDaySelection,
  applyHourSelection,
  applyMinuteSelection,
  applyTimeInput,
  clampDay,
  filterTimeDraft,
  formatClockTime,
  formatDateTimeLabel,
  parseClockTime,
} from './date-time-picker-value.ts'

test('HOUR_OPTIONS and MINUTE_OPTIONS cover 24 hours and 5-minute steps', () => {
  assert.equal(HOUR_OPTIONS.length, 24)
  assert.equal(HOUR_OPTIONS[0], '00')
  assert.equal(HOUR_OPTIONS[23], '23')
  assert.deepEqual(MINUTE_OPTIONS, ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'])
})

test('formatClockTime zero-pads hours and minutes', () => {
  assert.equal(formatClockTime(0, 0), '00:00')
  assert.equal(formatClockTime(9, 5), '09:05')
  assert.equal(formatClockTime(23, 59), '23:59')
})

test('parseClockTime accepts 24-hour formats and rejects invalid times', () => {
  assert.deepEqual(parseClockTime('00:00'), { hours: 0, minutes: 0 })
  assert.deepEqual(parseClockTime('9:05'), { hours: 9, minutes: 5 })
  assert.deepEqual(parseClockTime('0917'), { hours: 9, minutes: 17 })
  assert.deepEqual(parseClockTime('23:59'), { hours: 23, minutes: 59 })
  assert.deepEqual(parseClockTime(' 15:30 '), { hours: 15, minutes: 30 })

  assert.equal(parseClockTime(''), null)
  assert.equal(parseClockTime('24:00'), null)
  assert.equal(parseClockTime('12:60'), null)
  assert.equal(parseClockTime('9:5'), null)
  assert.equal(parseClockTime('abc'), null)
  assert.equal(parseClockTime('09:30:00'), null)
})

test('filterTimeDraft permits only digits and at most one colon', () => {
  assert.equal(filterTimeDraft(''), true)
  assert.equal(filterTimeDraft('09'), true)
  assert.equal(filterTimeDraft('9:'), true)
  assert.equal(filterTimeDraft('09:30'), true)
  assert.equal(filterTimeDraft('0930'), true)
  assert.equal(filterTimeDraft('09:30:'), false)
  assert.equal(filterTimeDraft('0a9:30'), false)
  assert.equal(filterTimeDraft('09:3ก0'), false)
})

test('formatDateTimeLabel formats chosen date and 24-hour time or placeholder', () => {
  const day = new Date(2026, 11, 28, 0, 0, 0)
  assert.equal(formatDateTimeLabel({ time: '' }, 'Choose date & time'), 'Choose date & time')
  assert.equal(formatDateTimeLabel({ day, time: '09:00' }, 'Choose date & time'), 'Dec 28, 2026 · 09:00')
  assert.equal(formatDateTimeLabel({ day, time: '917' }, 'Choose date & time'), 'Dec 28, 2026 · 09:17')
  assert.equal(formatDateTimeLabel({ day, time: '25:71' }, 'Choose date & time'), 'Dec 28, 2026 · 25:71')
  assert.equal(formatDateTimeLabel({ day, time: '' }, 'Choose date & time'), 'Dec 28, 2026 · --:--')
})

test('clampDay clamps dates within minDate and maxDate', () => {
  const min = new Date(2027, 0, 10)
  const max = new Date(2027, 0, 20)
  assert.equal(clampDay(new Date(2027, 0, 5), min, max).toDateString(), min.toDateString())
  assert.equal(clampDay(new Date(2027, 0, 25), min, max).toDateString(), max.toDateString())
  const middle = new Date(2027, 0, 15)
  assert.equal(clampDay(middle, min, max).toDateString(), middle.toDateString())
})

test('applyDaySelection preserves existing time and fills defaultTime when blank', () => {
  const nextDay = new Date(2027, 0, 23)
  assert.deepEqual(applyDaySelection({ time: '' }, nextDay), { day: nextDay, time: DEFAULT_PICKER_TIME })
  assert.deepEqual(applyDaySelection({ time: '' }, nextDay, '14:30'), { day: nextDay, time: '14:30' })
  assert.deepEqual(applyDaySelection({ day: new Date(2027, 0, 22), time: '09:17' }, nextDay), { day: nextDay, time: '09:17' })
})

test('applyHourSelection keeps custom minute and defaults day when empty', () => {
  const fallback = new Date(2027, 0, 18)
  const existingDay = new Date(2027, 0, 22)

  assert.deepEqual(applyHourSelection({ day: existingDay, time: '09:17' }, 14, { fallbackDay: fallback }), {
    day: existingDay,
    time: '14:17',
  })
  assert.deepEqual(applyHourSelection({ time: '' }, 8, { fallbackDay: fallback }), {
    day: fallback,
    time: '08:00',
  })
  assert.deepEqual(applyHourSelection({ day: existingDay, time: '25:71' }, 16, { fallbackDay: fallback }), {
    day: existingDay,
    time: '16:00',
  })
  const minDate = new Date(2027, 0, 25)
  assert.equal(
    applyHourSelection({ time: '' }, 10, { fallbackDay: fallback, minDate }).day?.toDateString(),
    minDate.toDateString(),
  )
})

test('applyMinuteSelection keeps hour and defaults day when empty', () => {
  const fallback = new Date(2027, 0, 18)
  const existingDay = new Date(2027, 0, 22)

  assert.deepEqual(applyMinuteSelection({ day: existingDay, time: '14:17' }, 30, { fallbackDay: fallback }), {
    day: existingDay,
    time: '14:30',
  })
  assert.deepEqual(applyMinuteSelection({ time: '' }, 45, { fallbackDay: fallback, defaultTime: '10:00' }), {
    day: fallback,
    time: '10:45',
  })
  assert.deepEqual(applyMinuteSelection({ day: existingDay, time: '25:71' }, 15, { fallbackDay: fallback, defaultTime: '09:00' }), {
    day: existingDay,
    time: '09:15',
  })
})

test('applyTimeInput assigns clamped default day only once a valid time is entered', () => {
  const fallback = new Date(2027, 0, 18)
  const existingDay = new Date(2027, 0, 22)
  const minDate = new Date(2027, 0, 25)

  assert.deepEqual(applyTimeInput({ time: '' }, '09:', { fallbackDay: fallback }), { time: '09:' })
  assert.deepEqual(applyTimeInput({ time: '' }, '25:71', { fallbackDay: fallback }), { time: '25:71' })
  assert.deepEqual(applyTimeInput({ time: '' }, '09:17', { fallbackDay: fallback }), { day: fallback, time: '09:17' })
  assert.deepEqual(applyTimeInput({ time: '' }, '0917', { fallbackDay: fallback }), { day: fallback, time: '0917' })
  assert.equal(applyTimeInput({ time: '' }, '09:17', { fallbackDay: fallback, minDate }).day?.toDateString(), minDate.toDateString())
  assert.deepEqual(applyTimeInput({ day: existingDay, time: '09:17' }, '14:25', { fallbackDay: fallback }), { day: existingDay, time: '14:25' })
  assert.deepEqual(applyTimeInput({ day: existingDay, time: '09:17' }, '', { fallbackDay: fallback }), { day: existingDay, time: '' })
})
