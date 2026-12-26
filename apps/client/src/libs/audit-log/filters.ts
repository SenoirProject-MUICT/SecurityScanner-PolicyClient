import { dayStart, rangeBounds, rangeError, shortDay, type RangeKey } from './dates'
import { auditCategories, categoryLabel } from './describe'
import type { AuditQuery } from './types'

/** The filters and search, which live in the page address so a filtered view can be shared. */
export type AuditFilters = { category: string; actorId: string; q: string; range: RangeKey; from: string; to: string }

export const noFilters: AuditFilters = { category: '', actorId: '', q: '', range: 'any', from: '', to: '' }

export const rangeOptions: { value: RangeKey; label: string }[] = [
  { value: 'any', label: 'Any time' }, { value: 'today', label: 'Today' }, { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' }, { value: 'custom', label: 'Choose dates' },
]

const categories = new Set(auditCategories.map((item) => item.value))

/** Reads the address. Anyone can write one, so a value the page cannot use is dropped. */
export function readFilters(params: URLSearchParams): AuditFilters {
  const category = params.get('category') ?? ''
  const asked = rangeOptions.find((item) => item.value === params.get('range'))?.value ?? 'any'
  const day = (name: string) => { const value = params.get(name) ?? ''; return asked === 'custom' && dayStart(value) ? value : '' }
  const from = day('from')
  const to = day('to')
  const usable = asked !== 'custom' || Boolean((from || to) && !rangeError(from, to))
  return {
    category: categories.has(category) ? category : '',
    actorId: (params.get('actor_id') ?? '').slice(0, 100),
    q: (params.get('q') ?? '').slice(0, 100),
    range: usable ? asked : 'any',
    from: usable ? from : '',
    to: usable ? to : '',
  }
}

export function writeFilters({ category, actorId, q, range, from, to }: AuditFilters) {
  const custom = range === 'custom'
  const entries = { category, actor_id: actorId, q, range: range === 'any' ? '' : range, from: custom ? from : '', to: custom ? to : '' }
  return new URLSearchParams(Object.entries(entries).filter(([, value]) => value))
}

/** What to send: a search only from two characters on, and the range as instants. */
export function apiQuery({ category, actorId, q, range, from, to }: AuditFilters, now: Date): AuditQuery {
  const search = q.trim()
  return {
    ...(category && { category }),
    ...(actorId && { actor_id: actorId }),
    ...(search.length >= 2 && { q: search }),
    ...rangeBounds(range, from, to, now),
  }
}

export function rangeLabel({ range, from, to }: AuditFilters, now: Date) {
  if (range !== 'custom') return rangeOptions.find((item) => item.value === range)?.label ?? ''
  const first = dayStart(from)
  const last = dayStart(to)
  if (first && last) return from === to ? shortDay(first, now) : `${shortDay(first, now)} to ${shortDay(last, now)}`
  if (first) return `From ${shortDay(first, now)}`
  return last ? `Up to ${shortDay(last, now)}` : ''
}

export type FilterKey = 'range' | 'category' | 'actorId'

/** The filters that are on, each removable on its own. The search has its own box. */
export function activeFilters(filters: AuditFilters, personName: string, now: Date): { key: FilterKey; label: string }[] {
  return [
    ...(filters.range === 'any' ? [] : [{ key: 'range' as const, label: rangeLabel(filters, now) }]),
    ...(filters.category ? [{ key: 'category' as const, label: categoryLabel(filters.category) }] : []),
    ...(filters.actorId ? [{ key: 'actorId' as const, label: personName }] : []),
  ]
}

export const withoutFilter = (filters: AuditFilters, key: FilterKey): AuditFilters =>
  key === 'range' ? { ...filters, range: 'any', from: '', to: '' } : { ...filters, [key]: '' }

/**
 * Entry numbers are whole numbers. Anything else in the address must never reach the server: the list, the
 * count and the download live beside the entries, and asking for the download is itself recorded.
 */
export const isEntryId = (value: string) => /^\d+$/.test(value)
