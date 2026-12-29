import { formatMonthDayYear } from '../../libs/format/dates.ts'

export type DateTimeValue = { day?: Date; time: string }
export type RequiredDateTimeValue = { day: Date; time: string }

export const DEFAULT_PICKER_TIME = '09:00'

const pad = (value: number) => String(value).padStart(2, '0')

export const HOUR_OPTIONS: readonly string[] = Array.from({ length: 24 }, (_, hour) => pad(hour))
export const MINUTE_OPTIONS: readonly string[] = Array.from({ length: 12 }, (_, index) => pad(index * 5))

// Digits and at most one colon while typing ("0930", "09:30", "9:"); letters never reach the field.
const TIME_DRAFT_PATTERN = /^[0-9]*:?[0-9]*$/

export const formatClockTime = (hours: number, minutes: number) => `${pad(hours)}:${pad(minutes)}`

export function filterTimeDraft(value: string): boolean {
  return value.length <= 5 && TIME_DRAFT_PATTERN.test(value)
}

export function parseClockTime(value: string): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return hours <= 23 && minutes <= 59 ? { hours, minutes } : null
}

export function formatDateTimeLabel(value: DateTimeValue, placeholder: string): string {
  if (!value.day) return placeholder
  const dateText = formatMonthDayYear(value.day)
  const parsed = parseClockTime(value.time)
  const timeText = parsed ? formatClockTime(parsed.hours, parsed.minutes) : value.time.trim() || '--:--'
  return `${dateText} · ${timeText}`
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function clampDay(day: Date, minDate?: Date, maxDate?: Date): Date {
  const target = startOfDay(day)
  if (minDate) {
    const min = startOfDay(minDate)
    if (target < min) return min
  }
  if (maxDate) {
    const max = startOfDay(maxDate)
    if (target > max) return max
  }
  return target
}

function defaultParts(defaultTime: string): { hours: number; minutes: number } {
  return parseClockTime(defaultTime) ?? { hours: 9, minutes: 0 }
}

export function applyDaySelection(
  current: DateTimeValue,
  day: Date,
  defaultTime = DEFAULT_PICKER_TIME,
): DateTimeValue {
  return { day, time: current.time || defaultTime }
}

export function applyHourSelection(
  current: DateTimeValue,
  hour: number,
  options: { fallbackDay?: Date; minDate?: Date; maxDate?: Date } = {},
): DateTimeValue {
  const parsed = parseClockTime(current.time)
  const minutes = parsed ? parsed.minutes : 0
  const day = current.day ?? clampDay(options.fallbackDay ?? new Date(), options.minDate, options.maxDate)
  return { day, time: formatClockTime(hour, minutes) }
}

export function applyMinuteSelection(
  current: DateTimeValue,
  minute: number,
  options: { fallbackDay?: Date; defaultTime?: string; minDate?: Date; maxDate?: Date } = {},
): DateTimeValue {
  const parsed = parseClockTime(current.time)
  const fallback = defaultParts(options.defaultTime ?? DEFAULT_PICKER_TIME)
  const hours = parsed ? parsed.hours : fallback.hours
  const day = current.day ?? clampDay(options.fallbackDay ?? new Date(), options.minDate, options.maxDate)
  return { day, time: formatClockTime(hours, minute) }
}

/**
 * Applies a typed or pasted time string. Assigns the clamped default day once the time is valid
 * so typing or pasting never leaves a hidden time with an unset date (matching Hour/Minute clicks).
 */
export function applyTimeInput(
  current: DateTimeValue,
  time: string,
  options: { fallbackDay?: Date; minDate?: Date; maxDate?: Date } = {},
): DateTimeValue {
  if (current.day) return { day: current.day, time }
  if (!parseClockTime(time)) return { time }
  const day = clampDay(options.fallbackDay ?? new Date(), options.minDate, options.maxDate)
  return { day, time }
}
