import { clearRecentSearches } from '@/libs/search/recent'

export type ApiSession = { accessToken: string; refreshToken: string; expiresAt: number }
export type SessionSnapshot = { epoch: number; accessToken: string }

export const apiSessionStorageKey = 'policy-desk.api-auth.v1'

let sessionEpoch = 0
let tabSessionToken: string | null = null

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

export function captureApiSession(): SessionSnapshot | null {
  const session = readApiSession()
  if (!session) return null
  return { epoch: sessionEpoch, accessToken: session.accessToken }
}

export function isSameApiSession(snapshot: SessionSnapshot | null): boolean {
  if (!snapshot) return false
  const current = readApiSession()
  if (!current || sessionEpoch !== snapshot.epoch) return false
  return current.accessToken === snapshot.accessToken || current.accessToken === tabSessionToken
}

export function bumpApiSessionEpoch() {
  sessionEpoch += 1
  tabSessionToken = null
}

export function saveApiSession(session: ApiSession, { isRefresh = false }: { isRefresh?: boolean } = {}) {
  window.localStorage.setItem(apiSessionStorageKey, JSON.stringify(session))
  if (!isRefresh) sessionEpoch += 1
  tabSessionToken = session.accessToken
}
export function clearApiSession() {
  window.localStorage.removeItem(apiSessionStorageKey)
  bumpApiSessionEpoch()
  clearRecentSearches()
}
export function notifyApiAuthChange(user: import('./types').AuthUser | null) { window.dispatchEvent(new CustomEvent('policy-desk:api-auth', { detail: user })) }
