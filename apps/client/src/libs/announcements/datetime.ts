import { formatTime, parseTime } from '@/components/settings-overlay/sections/admin/maintenance-return-time-value'

export type AnnouncementDayTime = { day: Date; time: string }

export function localDay(iso: string | number): Date {
  const date = new Date(iso)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function localClock(iso: string | number): string {
  const date = new Date(iso)
  return formatTime(date.getHours(), date.getMinutes())
}

/** Combines a local calendar day and a typed time into one local instant. */
export function joinDayTime(day: Date, time: string): Date | null {
  const parsed = parseTime(time)
  if (!parsed) return null
  const { hours, minutes } = parsed
  const date = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0)
  if (date.getHours() !== hours || date.getMinutes() !== minutes || date.toDateString() !== day.toDateString()) return null
  return date
}

/** True when the day and the typed time are the same local minute as the stored instant. */
export function sameLocalMinute(day: Date, time: string, iso: string): boolean {
  const stored = new Date(iso)
  const parsed = parseTime(time)
  if (Number.isNaN(stored.getTime()) || !parsed) return false
  return stored.toDateString() === day.toDateString()
    && stored.getHours() === parsed.hours
    && stored.getMinutes() === parsed.minutes
}
