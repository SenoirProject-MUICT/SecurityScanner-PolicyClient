import { apiRequest, ApiRoute, fileUploadForm, HttpMethod } from '@/libs/api/client'
import {
  apiSessionStorageKey,
  bumpApiSessionEpoch,
  captureApiSession,
  clearApiSession,
  handleApiSessionStorageChange,
  isSameApiSession,
  notifyApiAuthChange,
  readApiSession,
  saveApiSession,
  type SessionSnapshot,
} from './session'
import type { AuthCapabilities, AuthService, AuthUser, DevicePage } from './types'

type AuthResult = { user: AuthUser; emailVerified?: boolean; session: { accessToken: string; refreshToken: string; expiresAt: number } | null }
type MeResult = { user: AuthUser; emailVerified?: boolean }

function mergeEmailVerified(result: MeResult | AuthResult): AuthUser {
  return result.emailVerified === undefined ? result.user : { ...result.user, emailVerified: result.emailVerified }
}

export const apiAuthService: AuthService = {
  hasStoredSession: () => readApiSession() !== null,
  async getCurrentUser() {
    const snapshot = captureApiSession()
    if (!snapshot) return null
    // apiRequest handles a definitive refusal after attempting refresh.
    const data = await apiRequest<MeResult>(ApiRoute.auth.me)
    if (!isSameApiSession(snapshot)) return null
    const user = mergeEmailVerified(data)
    notifyApiAuthChange(user)
    return user
  },
  async getCapabilities() {
    return apiRequest<AuthCapabilities>(ApiRoute.auth.capabilities, {}, false)
  },
  async signIn(email, password) {
    const result = await apiRequest<AuthResult>(ApiRoute.auth.signIn, { method: HttpMethod.Post, data: { email, password } }, false)
    if (!result.session) throw new Error('No active session was returned. Try signing in again.')
    saveApiSession(result.session)
    const snapshot = captureApiSession()
    notifyApiAuthChange(result.user)
    return tryRefreshCurrentUser(result.user, snapshot)
  },
  async signUp(email, password, name, registration) {
    const result = await apiRequest<AuthResult>(ApiRoute.auth.signUp, { method: HttpMethod.Post, data: { email, password, name, ...registration } }, false)
    if (!result.session) {
      notifyApiAuthChange(null)
      return null
    }
    saveApiSession(result.session)
    const snapshot = captureApiSession()
    notifyApiAuthChange(result.user)
    return tryRefreshCurrentUser(result.user, snapshot)
  },
  async updateProfile(name) {
    const snapshot = captureApiSession()
    if (!snapshot) throw new Error('Sign in before updating your profile.')
    const { user } = await apiRequest<{ user: AuthUser }>(ApiRoute.auth.me, { method: HttpMethod.Patch, data: { name } })
    if (!isSameApiSession(snapshot)) throw new Error('Your session ended. Sign in again.')
    notifyApiAuthChange(user)
    return tryRefreshCurrentUser(user, snapshot, true)
  },
  async uploadAvatar(file, { signal, onProgress } = {}) {
    await apiRequest<{ avatarUrl: string }>(ApiRoute.me.avatar, {
      method: HttpMethod.Post,
      data: fileUploadForm(file),
      signal,
      onUploadProgress: (event) => { if (event.total) onProgress?.(event.loaded / event.total) },
    })
    return refreshCurrentUser()
  },
  async deleteAvatar() {
    await apiRequest<{ avatarUrl: string | null }>(ApiRoute.me.avatar, { method: HttpMethod.Delete })
    return refreshCurrentUser()
  },
  async listDevices(after) {
    return apiRequest<DevicePage>(ApiRoute.auth.sessions, { params: { limit: 25, ...(after ? { after } : {}) } })
  },
  async signOutDevice(sessionId) {
    await apiRequest<void>(ApiRoute.auth.session(sessionId), { method: HttpMethod.Delete })
  },
  async signOutOtherDevices() {
    await apiRequest<{ revokedCount: number }>(ApiRoute.auth.otherSessions, { method: HttpMethod.Delete })
  },
  async changePassword(currentPassword, newPassword) {
    await apiRequest<void>(ApiRoute.auth.changePassword, { method: HttpMethod.Post, data: { currentPassword, newPassword } })
  },
  async requestEmailConfirmation() {
    await apiRequest<void>(ApiRoute.auth.emailConfirmation, { method: HttpMethod.Post })
  },
  async completeEmailConfirmation(token) {
    const snapshot = captureApiSession()
    const result = await apiRequest<{ emailVerified: boolean }>(ApiRoute.auth.emailConfirmationComplete, { method: HttpMethod.Post, data: { token } })
    if (result.emailVerified && snapshot && isSameApiSession(snapshot)) {
      // Ignore refresh failures here; the caller updates the matching active user directly.
      try { await refreshCurrentUser(snapshot) } catch { /* confirmation already succeeded */ }
    }
    return result
  },
  async requestPasswordReset(email) {
    await apiRequest<{ accepted: boolean }>(ApiRoute.auth.passwordResets, { method: HttpMethod.Post, data: { email } }, false)
  },
  async completePasswordReset(token, newPassword) {
    await apiRequest<void>(ApiRoute.auth.passwordResetsComplete, { method: HttpMethod.Post, data: { token, newPassword } }, false)
    // Every device was signed out by the server, including this one.
    clearApiSession()
    notifyApiAuthChange(null)
  },
  async signOut() {
    try { await apiRequest<void>(ApiRoute.auth.signOut, { method: HttpMethod.Post, timeout: 3000 }) }
    finally { clearApiSession(); notifyApiAuthChange(null) }
  },
  subscribe(listener) {
    const handler = (event: Event) => listener((event as CustomEvent<AuthUser | null>).detail)
    const storageHandler = (event: StorageEvent) => {
      if (event.key !== null && event.key !== apiSessionStorageKey) return
      if (event.key === null) {
        bumpApiSessionEpoch()
        if (!readApiSession()) listener(null)
        return
      }
      const stayedSame = handleApiSessionStorageChange(event.oldValue, event.newValue)
      if (!stayedSame && !readApiSession()) listener(null)
    }
    window.addEventListener('policy-desk:api-auth', handler)
    window.addEventListener('storage', storageHandler)
    return {
      unsubscribe: () => {
        window.removeEventListener('policy-desk:api-auth', handler)
        window.removeEventListener('storage', storageHandler)
      },
    }
  },
}

/** The avatar endpoints answer with the stored URL only; the account itself is re-read from /auth/me. */
async function refreshCurrentUser(expectedSnapshot?: SessionSnapshot | null): Promise<AuthUser> {
  const snapshot = expectedSnapshot ?? captureApiSession()
  const data = await apiRequest<MeResult>(ApiRoute.auth.me)
  if (!isSameApiSession(snapshot)) {
    throw new Error('Your session ended. Sign in again.')
  }
  const user = mergeEmailVerified(data)
  notifyApiAuthChange(user)
  return user
}

/** Re-read /auth/me to pick up emailVerified without failing the call that already succeeded. */
async function tryRefreshCurrentUser(fallback: AuthUser, snapshot: SessionSnapshot | null, requireActiveSession = false): Promise<AuthUser> {
  try {
    return await refreshCurrentUser(snapshot)
  } catch (error) {
    if (requireActiveSession && !isSameApiSession(snapshot)) throw error
    return fallback
  }
}
