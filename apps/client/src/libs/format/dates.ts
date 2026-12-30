import { formatLocale } from './language.ts'

export type DateInput = Date | string | number

export function toDate(value: DateInput): Date | null {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const formats = new Map<string, Intl.DateTimeFormat>()

function format(value: DateInput, region: 'US' | 'GB', options: Intl.DateTimeFormatOptions): string {
  const date = toDate(value)
  if (!date) return ''
  const locale = formatLocale(region)
  const zone = options.timeZone ?? browserTimeZone()
  const key = `${locale}|${zone}|${JSON.stringify(options)}`
  let formatter = formats.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    formats.set(key, formatter)
  }
  const formatted = formatter.format(date)
  // ICU's en-GB short month is "Sept"; the app has always shown "Sep".
  return region === 'GB' && options.month === 'short' ? formatted.replace(/\bSept\b/, 'Sep') : formatted
}

const US_MONTH_DAY = { month: 'short', day: 'numeric' } as const
const US_MONTH_DAY_YEAR = { month: 'short', day: 'numeric', year: 'numeric' } as const
const US_MONTH_DAY_LONG = { month: 'long', day: 'numeric' } as const
const US_MONTH_DAY_LONG_YEAR = { month: 'long', day: 'numeric', year: 'numeric' } as const
const US_MONTH_SHORT = { month: 'short' } as const
const GB_DAY_MONTH = { day: 'numeric', month: 'short' } as const
const GB_DAY_MONTH_YEAR = { day: 'numeric', month: 'short', year: 'numeric' } as const

/** `Dec 27` */
export const formatMonthDay = (value: DateInput) => format(value, 'US', US_MONTH_DAY)
/** `Dec 27, 2026` */
export const formatMonthDayYear = (value: DateInput) => format(value, 'US', US_MONTH_DAY_YEAR)
/** `Dec 27`, with the year when it is not the same year as `now`. */
export function formatMonthDayAutoYear(value: DateInput, now = new Date()) {
  const date = toDate(value)
  if (!date) return ''
  return format(date, 'US', date.getFullYear() === now.getFullYear() ? US_MONTH_DAY : US_MONTH_DAY_YEAR)
}
/** `Dec 27, 2:05 PM`, with the year when it is not the same year as `now`. */
export function formatMonthDayAutoYearTime(value: DateInput, now = new Date()) {
  const date = toDate(value)
  if (!date) return ''
  const day = date.getFullYear() === now.getFullYear() ? US_MONTH_DAY : US_MONTH_DAY_YEAR
  return format(date, 'US', { ...day, hour: 'numeric', minute: '2-digit' })
}
/** `December 27`, with the year when it is not the same year as `now`. */
export function formatMonthDayLongAutoYear(value: DateInput, now = new Date()) {
  const date = toDate(value)
  if (!date) return ''
  return format(date, 'US', date.getFullYear() === now.getFullYear() ? US_MONTH_DAY_LONG : US_MONTH_DAY_LONG_YEAR)
}
/** `27 Dec` */
export const formatDayMonth = (value: DateInput) => format(value, 'GB', GB_DAY_MONTH)
/** `27 Dec 2026` */
export const formatDayMonthYear = (value: DateInput) => format(value, 'GB', GB_DAY_MONTH_YEAR)
/** `27 Dec`, with the year when it is not the same year as `now`. */
export function formatDayMonthAutoYear(value: DateInput, now = new Date()) {
  const date = toDate(value)
  if (!date) return ''
  return format(date, 'GB', date.getFullYear() === now.getFullYear() ? GB_DAY_MONTH : GB_DAY_MONTH_YEAR)
}
/** The stored UTC calendar day: `27 Dec 2026`. */
export const formatDayMonthYearUtc = (value: DateInput) =>
  format(value, 'GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
/** `December 27, 2026` */
export const formatLongDate = (value: DateInput) =>
  format(value, 'US', { day: 'numeric', month: 'long', year: 'numeric' })
/** `27 December 2026` */
export const formatLongDayMonthYear = (value: DateInput) =>
  format(value, 'GB', { day: 'numeric', month: 'long', year: 'numeric' })
export const formatWeekdayShort = (value: DateInput) => format(value, 'US', { weekday: 'short' })
export const formatWeekdayLong = (value: DateInput) => format(value, 'US', { weekday: 'long' })
export const formatMonthLong = (value: DateInput) => format(value, 'US', { month: 'long' })
export const formatMonthShort = (value: DateInput) => format(value, 'US', US_MONTH_SHORT)
export const formatMonthYear = (value: DateInput) => format(value, 'US', { month: 'long', year: 'numeric' })

/** `14:05` */
export const formatTime = (value: DateInput) =>
  format(value, 'US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** `2:05 PM` */
export const formatHourMinute = (value: DateInput) =>
  format(value, 'US', { hour: 'numeric', minute: '2-digit' })
/** `Dec 27, 14:05` */
export const formatShortDateTime = (value: DateInput) =>
  format(value, 'US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** `Dec 27, 2026, 2:05 PM` */
export const formatMonthDayYearTime = (value: DateInput) =>
  format(value, 'US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
/** `Dec 27, 2026, 02:05 PM` */
export const formatFullDateTime = (value: DateInput) =>
  format(value, 'US', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
/** `Dec 27, 2026, 2:05 PM` */
export const formatMediumDateTime = (value: DateInput) =>
  format(value, 'US', { dateStyle: 'medium', timeStyle: 'short' })
/** `12/27/2026, 2:05:09 PM` */
export const formatDateTimeNumeric = (value: DateInput) =>
  format(value, 'US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
/** `12/27/2026` */
export const formatDateNumeric = (value: DateInput) =>
  format(value, 'US', { year: 'numeric', month: 'numeric', day: 'numeric' })

/** The language of an explicitly requested locale, not the page language. */
function explicitLocale(language: string, region: 'US' | 'GB'): string {
  return language.toLowerCase().startsWith('th') ? 'th-TH' : `en-${region}`
}

function formatBangkok(value: DateInput, language: string, options: Intl.DateTimeFormatOptions): string {
  const date = toDate(value)
  if (!date) return ''
  return new Intl.DateTimeFormat(explicitLocale(language, 'GB'), { ...options, timeZone: 'Asia/Bangkok' }).format(date)
}

/** `29 Jan 2027` in Bangkok time, for the Deleted workspaces deadline. */
export const formatBangkokDate = (value: DateInput, language: string) =>
  formatBangkok(value, language, { day: 'numeric', month: 'short', year: 'numeric' })

/** `29 Jan 2027, 14:00` in Bangkok time. */
export const formatBangkokDateTime = (value: DateInput, language: string) =>
  formatBangkok(value, language, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The reader's time zone; the same choice for every date shown in the app. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}
