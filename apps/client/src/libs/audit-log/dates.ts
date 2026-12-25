/**
 * Days and times as the reader sees them. Every range is built from calendar days in the reader's time zone,
 * never from multiples of 24 hours, so a day is 23 or 25 hours long when the clocks change.
 */
export type RangeKey = 'any' | 'today' | '7d' | '30d' | 'custom'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const two = (value: number) => String(value).padStart(2, '0')

export const localDayKey = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`

/** The first instant of a `YYYY-MM-DD` day, `offset` days later; null when it is not a real day. */
export function dayStart(key: string, offset = 0): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  // Noon exists on every day, so it tells a real date from an overflowing one.
  if (localDayKey(new Date(year, month, day, 12)) !== key) return null
  return new Date(year, month, day + offset)
}

const daysBack: Partial<Record<RangeKey, number>> = { today: 0, '7d': 6, '30d': 29 }

/** The `from` and `to` to send. `to` is the start of the day after the last one, because it is not included. */
export function rangeBounds(range: RangeKey, from: string, to: string, now: Date): { from?: string; to?: string } {
  if (range === 'any') return {}
  if (range === 'custom') {
    const first = dayStart(from)
    const end = dayStart(to, 1)
    return { ...(first && { from: first.toISOString() }), ...(end && { to: end.toISOString() }) }
  }
  const back = daysBack[range] ?? 0
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()]
  return { from: new Date(year, month, day - back).toISOString(), to: new Date(year, month, day + 1).toISOString() }
}

export const rangeError = (from: string, to: string) => from && to && to < from ? 'Choose a day on or after From.' : null

/** `26 December`, with the year when it is not this year. */
export function dayText(date: Date, now: Date) {
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year}`
}

/** `18 Dec`, with the year when it is not this year; for the chips, which are short. */
export function shortDay(date: Date, now: Date) {
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`
  return `${date.getDate()} ${MONTHS[date.getMonth()].slice(0, 3)}${year}`
}

export function dayHeading(key: string, now: Date) {
  const date = dayStart(key)
  if (!date) return { title: key, date: '' }
  const yesterday = localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const title = key === localDayKey(now) ? 'Today' : key === yesterday ? 'Yesterday' : WEEKDAYS[date.getDay()]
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
