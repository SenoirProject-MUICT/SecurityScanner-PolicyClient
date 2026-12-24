import {
  API_KEY_EXPIRING_DANGER_DAYS,
  API_KEY_EXPIRING_WARN_DAYS,
  API_KEY_DEFAULT_SCOPE,
  API_KEY_SCANNER_SCOPE,
  API_KEY_STALE_DAYS,
  type ApiKey,
  type ApiKeyScope,
} from './types.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export type ApiKeyLifecycleStatus = 'active' | 'revoked' | 'expired'
export type ApiKeyExpiryTone = 'normal' | 'warn' | 'danger'
export type ApiKeyTab = 'active' | 'stale' | 'history'
export type ApiKeySort = 'expires-soonest' | 'last-used' | 'newest' | 'name'

export interface ApiKeyDescription {
  status: ApiKeyLifecycleStatus
  isActive: boolean
  isStale: boolean
  staleDays: number
  staleMessage: string | null
  expiryTone: ApiKeyExpiryTone
  daysUntilExpiry: number
  lastUsedLabel: string
  expiryLabel: string
  createdDateLabel: string
  revokedDateLabel: string | null
}

export interface ApiKeyCounts {
  active: number
  stale: number
  history: number
}

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function formatShortDate(iso: string): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return 'Unknown date'
  return dateFormatter.format(new Date(time))
}

export function formatFullDateTime(iso: string): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return 'Unknown date'
  return new Date(time).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatClockTime(timeMs: number): string {
  return timeFormatter.format(new Date(timeMs))
}

export function formatRelativePast(iso: string, now: Date, prefix: 'Used' | 'Created'): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return prefix === 'Used' ? 'No use recorded' : 'Unknown date'
  const diffMs = Math.max(0, now.getTime() - time)
  if (diffMs < MINUTE_MS) return prefix === 'Used' ? 'Used just now' : 'Created just now'
  if (diffMs < HOUR_MS) {
    const minutes = Math.floor(diffMs / MINUTE_MS)
    return `${prefix} ${minutes} min ago`
  }
  if (diffMs < DAY_MS) {
    const hours = Math.floor(diffMs / HOUR_MS)
    return `${prefix} ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  }
  const dateLabel = formatShortDate(iso)
  return prefix === 'Used' ? `Last used ${dateLabel}` : `Created ${dateLabel}`
}

export function describeApiKey(key: ApiKey, now: Date = new Date()): ApiKeyDescription {
  const nowMs = now.getTime()
  const expiresMs = Date.parse(key.expiresAt)
  const createdMs = Date.parse(key.createdAt)
  const lastUsedMs = key.lastUsedAt ? Date.parse(key.lastUsedAt) : Number.NaN

  // Revoked wins over Expired in history.
  const isRevoked = Boolean(key.revokedAt)
  const isExpired = !isRevoked && Number.isFinite(expiresMs) && expiresMs <= nowMs
  const status: ApiKeyLifecycleStatus = isRevoked ? 'revoked' : isExpired ? 'expired' : 'active'
  const isActive = status === 'active'

  const daysUntilExpiry = Number.isFinite(expiresMs)
    ? Math.max(0, Math.ceil((expiresMs - nowMs) / DAY_MS))
    : Number.POSITIVE_INFINITY

  let expiryTone: ApiKeyExpiryTone = 'normal'
  if (isActive && daysUntilExpiry <= API_KEY_EXPIRING_DANGER_DAYS) expiryTone = 'danger'
  else if (isActive && daysUntilExpiry <= API_KEY_EXPIRING_WARN_DAYS) expiryTone = 'warn'

  const referenceMs = Number.isFinite(lastUsedMs) ? lastUsedMs : createdMs
  const staleDays = isActive && Number.isFinite(referenceMs)
    ? Math.floor(Math.max(0, nowMs - referenceMs) / DAY_MS)
    : 0
  const isStale = isActive && staleDays >= API_KEY_STALE_DAYS

  const staleMessage = !isStale
    ? null
    : key.lastUsedAt
      ? `Not used in ${staleDays} days. If no tool needs it, revoke it.`
      : `No use recorded in the ${staleDays} days since it was created. If no tool needs it, revoke it.`

  const lastUsedLabel = key.lastUsedAt ? formatRelativePast(key.lastUsedAt, now, 'Used') : 'No use recorded'
  const expiresDate = formatShortDate(key.expiresAt)
  let expiryLabel: string
  if (status === 'expired') {
    expiryLabel = `Expired ${expiresDate}`
  } else if (isActive && daysUntilExpiry === 0) {
    expiryLabel = `Expires ${expiresDate} · today`
  } else if (isActive && daysUntilExpiry === 1) {
    expiryLabel = `Expires ${expiresDate} · tomorrow`
  } else if (isActive && daysUntilExpiry <= API_KEY_EXPIRING_WARN_DAYS) {
    expiryLabel = `Expires ${expiresDate} · in ${daysUntilExpiry} days`
  } else {
    expiryLabel = `Expires ${expiresDate}`
  }

  return {
    status,
    isActive,
    isStale,
    staleDays,
    staleMessage,
    expiryTone,
    daysUntilExpiry,
    lastUsedLabel,
    expiryLabel,
    createdDateLabel: formatRelativePast(key.createdAt, now, 'Created'),
    revokedDateLabel: key.revokedAt ? `Revoked ${formatShortDate(key.revokedAt)}` : null,
  }
}

export function getApiKeyCounts(keys: ApiKey[], now: Date = new Date()): ApiKeyCounts {
  let active = 0
  let stale = 0
  let history = 0
  for (const key of keys) {
    const info = describeApiKey(key, now)
    if (info.isActive) {
      active += 1
      if (info.isStale) stale += 1
    } else {
      history += 1
    }
  }
  return { active, stale, history }
}

export function matchesApiKeyQuery(key: ApiKey, rawQuery: string): boolean {
  const needle = rawQuery.trim().toLocaleLowerCase()
  if (!needle) return true
  return (
    key.name.toLocaleLowerCase().includes(needle) ||
    key.prefix.toLocaleLowerCase().includes(needle)
  )
}

export function filterApiKeys(keys: ApiKey[], tab: ApiKeyTab, query: string, now: Date = new Date()): ApiKey[] {
  return keys.filter((key) => {
    const info = describeApiKey(key, now)
    if (tab === 'active' && !info.isActive) return false
    if (tab === 'stale' && !info.isStale) return false
    if (tab === 'history' && info.isActive) return false
    return matchesApiKeyQuery(key, query)
  })
}

export function sortApiKeys(
  keys: ApiKey[],
  sort: ApiKeySort,
  highlightedIds?: ReadonlySet<string>,
): ApiKey[] {
  return [...keys].sort((a, b) => {
    if (highlightedIds?.size) {
      const aNew = highlightedIds.has(a.id)
      const bNew = highlightedIds.has(b.id)
      if (aNew !== bNew) return aNew ? -1 : 1
    }
    switch (sort) {
      case 'expires-soonest': {
        const diff = Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
        return diff !== 0 ? diff : a.name.localeCompare(b.name)
      }
      case 'last-used': {
        const aTime = a.lastUsedAt ? Date.parse(a.lastUsedAt) : -Infinity
        const bTime = b.lastUsedAt ? Date.parse(b.lastUsedAt) : -Infinity
        return bTime - aTime
      }
      case 'newest':
        return Date.parse(b.createdAt) - Date.parse(a.createdAt)
      case 'name':
        return a.name.localeCompare(b.name)
    }
  })
}

export function resolveCreatorName(
  createdBy: string | null | undefined,
  memberNames: ReadonlyMap<string, string>,
): { name: string; unavailable: boolean } {
  if (!createdBy) return { name: 'Unavailable', unavailable: true }
  const found = memberNames.get(createdBy)?.trim()
  if (!found) return { name: 'Unavailable', unavailable: true }
  return { name: found, unavailable: false }
}

export function formatExpiryPreview(days: number, now: Date = new Date()): string {
  return dateFormatter.format(new Date(now.getTime() + days * DAY_MS))
}

export interface ApiKeyType {
  scope: ApiKeyScope
  label: string
  /** What a key of this type can do, and when to choose it. */
  description: string
  /** The help page that shows how to call the API with it. */
  guidePath: string
  /** The help page that calls it from the browser. */
  tryPath: string
}

/** The types a person can create, the server's default first. */
export const API_KEY_TYPES: readonly ApiKeyType[] = [
  {
    scope: API_KEY_DEFAULT_SCOPE,
    label: 'Regular',
    description: 'Reads policies a page at a time, with filters. Pick it for scripts and dashboards that look some up.',
    guidePath: '/help/api/list',
    tryPath: '/help/api/try?endpoint=list',
  },
  {
    scope: API_KEY_SCANNER_SCOPE,
    label: 'Scanner',
    description: 'Reads every active and inactive policy in one call. Pick it for a scanner or CI job that checks code.',
    guidePath: '/help/api',
    tryPath: '/help/api/try',
  },
]

/** `undefined` for scopes this app does not know. */
export function findApiKeyType(scopes: readonly ApiKeyScope[]): ApiKeyType | undefined {
  return scopes.length === 1 ? API_KEY_TYPES.find((type) => type.scope === scopes[0]) : undefined
}

/** A scope this app does not know keeps its raw name, so it is never mistaken for a type it is not. */
export function getApiKeyTypeLabel(scopes: readonly ApiKeyScope[]): string {
  return findApiKeyType(scopes)?.label ?? scopes.join(', ')
}
