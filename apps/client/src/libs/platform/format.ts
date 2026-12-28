import { formatFriendlyDateTime, formatLongDate as longDate, formatMonthDay, formatTime, relativeTimePlatform } from '../format/index.ts'

function parseDate(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatLongDate(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? longDate(date) : ''
}

export function formatShortDate(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? formatMonthDay(date) : ''
}

export function formatDateTime(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? formatFriendlyDateTime(date) : ''
}

export function formatTimeOnly(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? formatTime(date) : ''
}

export function formatRelativeTime(iso: string | null | undefined): string {
  return parseDate(iso) ? relativeTimePlatform(iso) : 'Never'
}
