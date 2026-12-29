import { clearRecentSearches } from '@/libs/search/recent'
import { createSessionGuard, type SessionSnapshot } from './session-identity'

export type ApiSession = { accessToken: string; refreshToken: string; expiresAt: number }
export type { SessionSnapshot }

export const apiSessionStorageKey = 'policy-desk.api-auth.v1'
export const apiSessionChangedEvent = 'policy-desk:api-session-changed'

export function parseApiSessionAccessToken(raw: string | null): string | null {
  try {
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<ApiSession>
    return typeof value.accessToken === 'string' && value.accessToken ? value.accessToken : null
  } catch { return null }
}

export function readApiSession(): ApiSession | null {
  try {
    const raw = window.localStorage.getItem(apiSessionStorageKey)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<ApiSession>
    return typeof value.accessToken === 'string' && typeof value.refreshToken === 'string' && typeof value.expiresAt === 'number'
      ? value as ApiSession
      : null
  } catch { return null }
}

const sessionGuard = createSessionGuard(() => readApiSession()?.accessToken ?? null)
let displayedSession: SessionSnapshot | null = null

export function checkDisplayedApiSession(session: ApiSession | null): boolean {
  if (!displayedSession || sessionGuard.isSame(displayedSession, session?.accessToken ?? null)) return true
  window.dispatchEvent(new Event(apiSessionChangedEvent))
  return false
}

export function captureApiSession(): SessionSnapshot | null {
  return sessionGuard.capture()
}

export function isSameApiSession(snapshot: SessionSnapshot | null): boolean {
  return sessionGuard.isSame(snapshot)
}

export function handleApiSessionStorageChange(oldRaw: string | null, newRaw: string | null): boolean {
  return sessionGuard.handleStorageChange(
    parseApiSessionAccessToken(oldRaw),
    parseApiSessionAccessToken(newRaw),
  )
}

export function bumpApiSessionEpoch() {
  sessionGuard.bumpEpoch()
}

export function saveApiSession(session: ApiSession, { isRefresh = false }: { isRefresh?: boolean } = {}) {
  window.localStorage.setItem(apiSessionStorageKey, JSON.stringify(session))
  sessionGuard.recordSave(session.accessToken, { isRefresh })
}
export function clearApiSession() {
  window.localStorage.removeItem(apiSessionStorageKey)
  sessionGuard.bumpEpoch()
  clearRecentSearches()
}
export function notifyApiAuthChange(user: import('./types').AuthUser | null) {
  displayedSession = user ? captureApiSession() : null
  window.dispatchEvent(new CustomEvent('policy-desk:api-auth', { detail: user }))
}
