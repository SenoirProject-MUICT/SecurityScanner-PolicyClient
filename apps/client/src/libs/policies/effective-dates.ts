const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const mediumDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export const MIN_EFFECTIVE_YEAR = 1900
export const MAX_EFFECTIVE_YEAR = 2100

/** Parse a YYYY-MM-DD key as the user's local calendar day (never UTC). */
export function parseDateKey(value: string): Date | undefined {
  const match = ISO_DATE_PATTERN.exec(value)
  if (!match) return undefined
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? undefined : date
}

export function formatDateKey(value: string) {
  const date = parseDateKey(value)
  return date ? mediumDate.format(date) : ''
}

export function daysInRange(from: string, until: string) {
  const start = parseDateKey(from)
  const end = parseDateKey(until)
  if (!start || !end) return 0
  return Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
}

export function isValidEffectiveDate(value: string) {
  const match = ISO_DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < MIN_EFFECTIVE_YEAR || year > MAX_EFFECTIVE_YEAR) return false
  const parsed = parseDateKey(value)
  return Boolean(parsed) && parsed!.getFullYear() === year && parsed!.getMonth() === month - 1 && parsed!.getDate() === day
}
