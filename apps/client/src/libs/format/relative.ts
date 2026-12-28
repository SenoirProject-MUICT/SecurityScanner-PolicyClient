import { formatMonthDayAutoYear, formatMonthDayYear, formatShortDateTime, formatTime, formatWeekdayShort, toDate, type DateInput } from './dates.ts'
import { getLanguage } from './language.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 86_400_000
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
const sameLocalDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
const relativeFormats = new Map<string, Intl.RelativeTimeFormat>()

function relativeFormat() {
  const language = getLanguage()
  let formatter = relativeFormats.get(language)
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
    relativeFormats.set(language, formatter)
  }
  return formatter
}

/** `Today`, `Yesterday`, `Earlier` for notification groups. */
export function dayGroup(value: DateInput, now: Date = new Date()): 'Today' | 'Yesterday' | 'Earlier' {
  const date = toDate(value)
  if (!date) return 'Earlier'
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY)
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : 'Earlier'
}

/** Notifications: `Just now`, `4 min ago`, `1 h ago`, `Yesterday`, `Mon`, then `Dec 9` (`Dec 9, 2026`). */
export function relativeTimeShort(value: DateInput, now: Date = new Date()): string {
  const date = toDate(value)
  if (!date) return ''
  const age = now.getTime() - date.getTime()
  if (age < MINUTE) return 'Just now'
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`
  if (dayGroup(date, now) === 'Today') return `${Math.floor(age / HOUR)} h ago`
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY)
  if (days === 1) return 'Yesterday'
  if (days < 7) return formatWeekdayShort(date)
  return formatMonthDayAutoYear(date, now)
}

/** Policy status and history: `just now`, `4 minutes ago`, `1 hour ago`, `yesterday`, then `Dec 27, 2026`. */
export function relativeTimeLong(value: DateInput, now: Date = new Date()): string {
  const then = toDate(value)
  if (!then) return 'recently'
  const minutes = Math.floor((now.getTime() - then.getTime()) / MINUTE)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return formatMonthDayYear(then)
}

/** Workspace activity: `Just now`, `2 hours ago`, `yesterday`, `3 days ago`, then `Mar 3` (`Mar 3, 2025`). */
export function relativeTimeAuto(value: DateInput, now: Date = new Date()): string {
  const date = toDate(value)
  if (!date) return ''
  const seconds = (date.getTime() - now.getTime()) / 1000
  const days = Math.floor(-seconds / (DAY / 1000))
  if (-seconds < 60) return 'Just now'
  const relative = relativeFormat()
  if (-seconds < 3600) return relative.format(Math.round(seconds / 60), 'minute')
  if (-seconds < DAY / 1000) return relative.format(Math.round(seconds / 3600), 'hour')
  if (days < 7) return relative.format(-days, 'day')
  return formatMonthDayAutoYear(date, now)
}

/** `Today, 14:05`, `Yesterday, 14:05`, or `Dec 27, 14:05`. */
export function formatFriendlyDateTime(value: DateInput, now: Date = new Date()): string {
  const date = toDate(value)
  if (!date) return ''
  if (sameLocalDay(date, now)) return `Today, ${formatTime(date)}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameLocalDay(date, yesterday)) return `Yesterday, ${formatTime(date)}`
  return formatShortDateTime(date)
}

/** Platform dates: `Just now`, `4 minutes ago`, `1 hour ago`, then the friendly date. */
export function relativeTimePlatform(value: DateInput | null | undefined, now: Date = new Date()): string {
  if (value === null || value === undefined || value === '') return 'Never'
  const date = toDate(value)
  if (!date) return 'Never'
  const diffSeconds = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000))
  if (diffSeconds < 60) return 'Just now'
  const minutes = Math.floor(diffSeconds / 60)
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  return formatFriendlyDateTime(date, now)
}
