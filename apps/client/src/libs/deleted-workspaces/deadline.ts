import { formatBangkokDate, formatBangkokDateTime } from '../format/dates.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000
const MAX_RESTORE_DAYS = 30

/** How much time is left before a deleted workspace is permanently removed. */
export type Remaining =
  | { expired: true }
  | { expired: false; unit: 'days' | 'hours' | 'minutes'; count: number }

/**
 * Server timestamps decide the deadline. Partial units round up so the time shown to the owner
 * is never shorter than what the server will still allow; the inclusive deadline is expired.
 */
export function remainingUntil(deadline: string | number, nowMs: number = Date.now()): Remaining {
  const end = typeof deadline === 'number' ? deadline : Date.parse(deadline)
  if (!Number.isFinite(end)) return { expired: true }
  const left = end - nowMs
  if (left <= 0) return { expired: true }
  if (left >= DAY_MS) {
    return { expired: false, unit: 'days', count: Math.min(MAX_RESTORE_DAYS, Math.ceil(left / DAY_MS)) }
  }
  if (left >= HOUR_MS) return { expired: false, unit: 'hours', count: Math.ceil(left / HOUR_MS) }
  return { expired: false, unit: 'minutes', count: Math.max(1, Math.ceil(left / MINUTE_MS)) }
}

export function remainingTextKey(remaining: Remaining): string {
  if (remaining.expired) return 'deletedWorkspaces.remaining.expired'
  if (remaining.unit === 'days') return remaining.count === 1 ? 'deletedWorkspaces.remaining.daysOne' : 'deletedWorkspaces.remaining.daysMany'
  if (remaining.unit === 'hours') return remaining.count === 1 ? 'deletedWorkspaces.remaining.hoursOne' : 'deletedWorkspaces.remaining.hoursMany'
  return remaining.count === 1 ? 'deletedWorkspaces.remaining.minutesOne' : 'deletedWorkspaces.remaining.minutesMany'
}

/** "30 Dec 2026" in Bangkok, the time zone the Deleted workspaces screen promises. */
export function formatRestoreDate(value: string | number, language: string): string {
  return formatBangkokDate(value, language)
}

/** "29 Jan 2027, 14:00 ICT" in Bangkok. */
export function formatRestoreDeadline(value: string | number, language: string): string {
  const formatted = formatBangkokDateTime(value, language)
  return formatted ? `${formatted} ICT` : ''
}

/** A short readable piece of the id, so two workspaces with the same name stay distinguishable. */
export function shortWorkspaceId(id: string): string {
  const trimmed = id.trim()
  if (!trimmed) return ''
  const segment = trimmed.split(/[-_]/).pop() ?? ''
  const tail = segment.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (tail && tail.length <= 4) return tail
  const whole = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return whole.slice(-4)
}
