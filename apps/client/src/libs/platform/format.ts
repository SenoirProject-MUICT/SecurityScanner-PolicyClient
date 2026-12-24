const dateOnly = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
const shortDateTime = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
const timeOnly = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })

function parseDate(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export function formatLongDate(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? dateOnly.format(date) : ''
}

export function formatShortDate(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? shortDate.format(date) : ''
}

export function formatDateTime(iso: string | null | undefined): string {
  const date = parseDate(iso)
  if (!date) return ''
  const now = new Date()
  if (isSameDay(date, now)) return `Today, ${timeOnly.format(date)}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (isSameDay(date, yesterday)) return `Yesterday, ${timeOnly.format(date)}`
  return shortDateTime.format(date)
}

export function formatTimeOnly(iso: string | null | undefined): string {
  const date = parseDate(iso)
  return date ? timeOnly.format(date) : ''
}

export function formatRelativeTime(iso: string | null | undefined): string {
  const date = parseDate(iso)
  if (!date) return 'Never'
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  if (diffSeconds < 60) return 'Just now'
  const minutes = Math.floor(diffSeconds / 60)
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  return formatDateTime(iso)
}
