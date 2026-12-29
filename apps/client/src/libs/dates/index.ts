import { getLanguage } from '../format/language.ts'

/**
 * Shared calendar-day and time-zone rules for Zentra.
 * Every range is built from calendar days in the reader's time zone, never from multiples of
 * 24 hours, so a day is 23 or 25 hours long when the clocks change.
 */
export type RangeKey = 'any' | 'today' | '7d' | '30d' | '90d' | '1y' | 'custom'
export type ChartRangePreset = 'today' | '7d' | '30d' | '90d' | '1y'
export type ChartRangeKey = ChartRangePreset | 'custom'
export type ChartBucket = 'hour' | 'day' | 'week' | 'month'

export type ChartRangeSelection = {
  range: ChartRangeKey
  from: string
  to: string
}

export type DayRange = {
  from: string
  to: string
}

export type ChartPresetOption = {
  value: ChartRangePreset
  label: string
  daysBack: number
}

export type ResolvedChartRange = {
  range: ChartRangeKey
  from: string
  to: string
  effectiveFrom: string
  days: number
  cut: boolean
  none: boolean
  previous: DayRange | null
  bounds: { from: string; to: string }
  previousBounds: { from: string; to: string } | null
  label: string
  sub: string
  when: string
  bucket: ChartBucket
  zone: string
}

/** Longest selectable chart range: 1 full calendar year including leap day. */
export const MAX_RANGE_DAYS = 366

export const DEFAULT_CHART_RANGE: ChartRangeSelection = { range: '30d', from: '', to: '' }

export const CHART_RANGE_PRESETS: readonly ChartPresetOption[] = [
  { value: 'today', label: 'Today', daysBack: 0 },
  { value: '7d', label: 'Last 7 days', daysBack: 6 },
  { value: '30d', label: 'Last 30 days', daysBack: 29 },
  { value: '90d', label: 'Last 90 days', daysBack: 89 },
  { value: '1y', label: 'Last year', daysBack: 364 },
]

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const THAI_WEEKDAYS = ['วันอาทิตย์', 'วันจันทร์', 'วันอังคาร', 'วันพุธ', 'วันพฤหัสบดี', 'วันศุกร์', 'วันเสาร์']
const THAI_SHORT_WEEKDAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.']
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
const THAI_SHORT_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const THAI_PRESET_LABELS: Record<ChartRangePreset, string> = {
  today: 'วันนี้',
  '7d': '7 วันล่าสุด',
  '30d': '30 วันล่าสุด',
  '90d': '90 วันล่าสุด',
  '1y': 'ปีที่แล้ว',
}
const isThai = () => getLanguage() === 'th'
const yearNumber = (year: number) => isThai() ? year + 543 : year

export const monthName = (index: number) => (isThai() ? THAI_MONTHS : MONTHS)[index] ?? ''
export const monthShortName = (index: number) => isThai() ? (THAI_SHORT_MONTHS[index] ?? '') : (MONTHS[index] ?? '').slice(0, 3)
/** A month and year in the reader's calendar: `December 2025` in English, `ธันวาคม 2568` in Thai. */
export const monthYearLabel = (year: number, monthIndex: number) => `${monthName(monthIndex)} ${yearNumber(year)}`

const two = (value: number) => String(value).padStart(2, '0')
const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86_400_000

const daysBackByRange: Partial<Record<RangeKey, number>> = {
  today: 0,
  '7d': 6,
  '30d': 29,
  '90d': 89,
  '1y': 364,
}

const presetByValue = new Map<string, ChartPresetOption>(CHART_RANGE_PRESETS.map((item) => [item.value, item]))

export const localDayKey = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`

/** The first instant of a `YYYY-MM-DD` day, `offset` days later; null when it is not a real day. */
export function dayStart(key: string, offset = 0): Date | null {
  const match = DAY_KEY_PATTERN.exec(key)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  // Noon exists on every day, so it tells a real date from an overflowing one.
  if (localDayKey(new Date(year, month, day, 12)) !== key) return null
  return new Date(year, month, day + offset)
}

/** Shifts a valid `YYYY-MM-DD` key by `offset` calendar days using noon to avoid DST traps. */
export function addDays(key: string, offset: number): string {
  const match = DAY_KEY_PATTERN.exec(key)
  if (!match) return key
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  const shifted = new Date(year, month, day + offset, 12)
  return localDayKey(shifted)
}

/** Calendar-day difference (`to - from`), or null when either key is invalid. */
export function dayDiff(from: string, to: string): number | null {
  const startMatch = DAY_KEY_PATTERN.exec(from)
  const endMatch = DAY_KEY_PATTERN.exec(to)
  if (!startMatch || !endMatch || !dayStart(from) || !dayStart(to)) return null
  const startUtc = Date.UTC(Number(startMatch[1]), Number(startMatch[2]) - 1, Number(startMatch[3]))
  const endUtc = Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]))
  return Math.round((endUtc - startUtc) / MS_PER_DAY)
}

/** Inclusive count of calendar days from `from` through `to`, or null when invalid or reversed. */
export function daysInRange(from: string, to: string): number | null {
  const diff = dayDiff(from, to)
  return diff === null || diff < 0 ? null : diff + 1
}

/** The `from` and `to` to send. `to` is the start of the day after the last one, because it is not included. */
export function rangeBounds(range: RangeKey, from: string, to: string, now: Date): { from?: string; to?: string } {
  if (range === 'any') return {}
  if (range === 'custom') {
    const first = dayStart(from)
    const end = dayStart(to, 1)
    return { ...(first && { from: first.toISOString() }), ...(end && { to: end.toISOString() }) }
  }
  const back = daysBackByRange[range] ?? 0
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()]
  return { from: new Date(year, month, day - back).toISOString(), to: new Date(year, month, day + 1).toISOString() }
}

export const rangeError = (from: string, to: string) =>
  from && to && to < from ? 'Choose a day on or after From.' : null

export function chartRangeError(
  from: string,
  to: string,
  options: { minDay?: string; maxDay?: string } = {},
): string | null {
  if (!from || !to) return null
  if (!dayStart(from) || !dayStart(to)) return 'Choose real calendar dates.'
  if (to < from) return 'Choose a day on or after From.'
  if (options.maxDay && to > options.maxDay) return 'Choose a day up to today.'
  if (options.minDay && from < options.minDay) return 'Choose a day on or after the workspace started.'
  const days = daysInRange(from, to)
  if (days === null || days > MAX_RANGE_DAYS) return 'Choose 1 year (366 days) or less.'
  return null
}

/**
 * The same number of calendar days immediately before `[from, to]`.
 * Returns null for a single day or when the earlier period starts before `startDay`.
 */
export function previousRange(from: string, to: string, startDay?: string): DayRange | null {
  const days = daysInRange(from, to)
  if (days === null || days <= 1) return null
  const prevFrom = addDays(from, -days)
  const prevTo = addDays(from, -1)
  if (startDay && prevFrom < startDay) return null
  return { from: prevFrom, to: prevTo }
}

/** `26 December`, with the year when it is not this year. */
export function dayText(date: Date, now: Date) {
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${yearNumber(date.getFullYear())}`
  return `${date.getDate()} ${monthName(date.getMonth())}${year}`
}

/** `18 Dec`, with the year when it is not this year; for the chips, which are short. */
export function shortDay(date: Date, now: Date) {
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${yearNumber(date.getFullYear())}`
  return `${date.getDate()} ${monthShortName(date.getMonth())}${year}`
}

/** Concise range wording matching the approved design: `24 Dec`, `21 to 27 Dec`, `23 Nov to 11 Dec`. */
export function formatRangeWords(fromKey: string, toKey: string, now: Date): string {
  const fromDate = dayStart(fromKey)
  const toDate = dayStart(toKey)
  if (!fromDate || !toDate) return ''
  if (fromKey === toKey) return shortDay(fromDate, now)
  const joiner = isThai() ? ' ถึง ' : ' to '
  const sameYear = fromDate.getFullYear() === toDate.getFullYear()
  if (sameYear && fromDate.getMonth() === toDate.getMonth()) {
    return `${fromDate.getDate()}${joiner}${shortDay(toDate, now)}`
  }
  return `${shortDay(fromDate, now)}${joiner}${shortDay(toDate, now)}`
}

export function pluralDays(count: number): string {
  if (isThai()) return `${count} วัน`
  return count === 1 ? '1 day' : `${count} days`
}

export function dayHeading(key: string, now: Date) {
  const date = dayStart(key)
  if (!date) return { title: key, date: '' }
  const yesterday = localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const title = key === localDayKey(now)
    ? (isThai() ? 'วันนี้' : 'Today')
    : key === yesterday
      ? (isThai() ? 'เมื่อวาน' : 'Yesterday')
      : (isThai() ? THAI_WEEKDAYS : WEEKDAYS)[date.getDay()]
  return { title, date: dayText(date, now) }
}

export function formatClock(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : `${two(date.getHours())}:${two(date.getMinutes())}`
}

/** `GMT+7`, for the moment given: the offset changes with daylight saving. */
export function zoneName(date: Date) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'shortOffset' }).formatToParts(date)
  return parts.find((item) => item.type === 'timeZoneName')?.value ?? ''
}

/** The time to the second for the reader, and in UTC for comparing with other systems. */
export function formatExact(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return { local: iso, zone: '', utc: '' }
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
  const utcClock = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} UTC`
  const otherDay = date.getUTCDate() !== date.getDate() ? `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ` : ''
  return {
    local: `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${clock}`,
    zone: zoneName(date),
    utc: otherDay + utcClock,
  }
}

/**
 * Reads a chart date selection from URL search parameters.
 * Invalid, incomplete, reversed, future, or over-limit addresses safely fall back to Last 30 days.
 * Valid dates before the workspace started stay readable so shared/old links can explain why they are empty.
 */
export function readChartRange(params: URLSearchParams, now: Date): ChartRangeSelection {
  const asked = params.get('range') ?? ''
  if (presetByValue.has(asked)) {
    return { range: asked as ChartRangePreset, from: '', to: '' }
  }
  if (asked === 'custom') {
    const from = params.get('from') ?? ''
    const to = params.get('to') ?? ''
    const today = localDayKey(now)
    if (from && to && !chartRangeError(from, to, { maxDay: today })) {
      return { range: 'custom', from, to }
    }
  }
  return { ...DEFAULT_CHART_RANGE }
}

/** Writes a chart date selection into URL search parameters, preserving unrelated parameters. */
export function writeChartRange(selection: ChartRangeSelection, existing?: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(existing)
  next.set('range', selection.range)
  if (selection.range === 'custom' && selection.from && selection.to) {
    next.set('from', selection.from)
    next.set('to', selection.to)
  } else {
    next.delete('from')
    next.delete('to')
  }
  return next
}

export function chartBucketForDays(days: number): ChartBucket {
  if (days <= 1) return 'hour'
  if (days <= 31) return 'day'
  if (days <= 183) return 'week'
  return 'month'
}

export function resolveChartRange(selection: ChartRangeSelection, now: Date, startDay?: string): ResolvedChartRange {
  const today = localDayKey(now)
  const preset = presetByValue.get(selection.range)
  const isCustom = !preset && selection.range === 'custom' && !chartRangeError(selection.from, selection.to, { maxDay: today })

  const activeRange: ChartRangeKey = preset ? preset.value : isCustom ? 'custom' : DEFAULT_CHART_RANGE.range
  const activePreset = presetByValue.get(activeRange)

  const from = activePreset ? addDays(today, -activePreset.daysBack) : selection.from
  const to = activePreset ? today : selection.to
  const days = daysInRange(from, to) ?? 1

  const validStart = startDay && dayStart(startDay) ? startDay : undefined
  const cut = Boolean(validStart && from < validStart)
  const none = Boolean(validStart && to < validStart)
  const effectiveFrom = cut && validStart ? validStart : from

  const previous = previousRange(from, to, validStart)
  const fromInstant = dayStart(from) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const toInstant = dayStart(to, 1) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const prevFromInstant = previous ? dayStart(previous.from) : null
  const prevToInstant = previous ? dayStart(previous.to, 1) : null

  const words = formatRangeWords(from, to, now)
  const label = activePreset
    ? (isThai() ? THAI_PRESET_LABELS[activePreset.value] : activePreset.label)
    : days === 1
      ? `${(isThai() ? THAI_SHORT_WEEKDAYS : SHORT_WEEKDAYS)[fromInstant.getDay()]} ${words}`
      : words

  const sub = activePreset ? words : pluralDays(days)
  const when = none ? words : formatRangeWords(effectiveFrom, to, now)

  return {
    range: activeRange,
    from,
    to,
    effectiveFrom,
    days,
    cut,
    none,
    previous,
    bounds: { from: fromInstant.toISOString(), to: toInstant.toISOString() },
    previousBounds: prevFromInstant && prevToInstant
      ? { from: prevFromInstant.toISOString(), to: prevToInstant.toISOString() }
      : null,
    label,
    sub,
    when,
    bucket: chartBucketForDays(days),
    zone: zoneName(now),
  }
}
