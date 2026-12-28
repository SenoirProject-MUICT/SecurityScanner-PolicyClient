import { apiRequest, ApiRoute, fileUploadForm, HttpMethod } from '@/libs/api/client'
import { apiSessionStorageKey, clearApiSession, notifyApiAuthChange, readApiSession, saveApiSession } from './session'
import type { AuthCapabilities, AuthService, AuthUser, DevicePage } from './types'

type AuthResult = { user: AuthUser; emailVerified?: boolean; session: { accessToken: string; refreshToken: string; expiresAt: number } | null }
type MeResult = { user: AuthUser; emailVerified?: boolean }

function mergeEmailVerified(result: MeResult | AuthResult): AuthUser {
  return result.emailVerified === undefined ? result.user : { ...result.user, emailVerified: result.emailVerified }
}

function isSameSession(expectedToken: string | null): boolean {
  return Boolean(expectedToken) && readApiSession()?.accessToken === expectedToken
}

export const apiAuthService: AuthService = {
  hasStoredSession: () => readApiSession() !== null,
  async getCurrentUser() {
    const session = readApiSession()
    if (!session) return null
    // apiRequest handles a definitive refusal after attempting refresh.
    const data = await apiRequest<MeResult>(ApiRoute.auth.me)
    if (!isSameSession(session.accessToken)) return null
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
    notifyApiAuthChange(result.user)
    return tryRefreshCurrentUser(result.user, result.session.accessToken)
  },
  async signUp(email, password, name) {
    const result = await apiRequest<AuthResult>(ApiRoute.auth.signUp, { method: HttpMethod.Post, data: { email, password, name } }, false)
    if (!result.session) {
      notifyApiAuthChange(null)
      return null
    }
    saveApiSession(result.session)
    notifyApiAuthChange(result.user)
    return tryRefreshCurrentUser(result.user, result.session.accessToken)
  },
  async updateProfile(name) {
    const session = readApiSession()
    if (!session) throw new Error('Sign in before updating your profile.')
    const { user } = await apiRequest<{ user: AuthUser }>(ApiRoute.auth.me, { method: HttpMethod.Patch, data: { name } })
    if (!isSameSession(session.accessToken)) throw new Error('Your session ended. Sign in again.')
    notifyApiAuthChange(user)
    return tryRefreshCurrentUser(user, session.accessToken, true)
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
    const session = readApiSession()
    const result = await apiRequest<{ emailVerified: boolean }>(ApiRoute.auth.emailConfirmationComplete, { method: HttpMethod.Post, data: { token } })
    if (result.emailVerified && session && isSameSession(session.accessToken)) {
      // Ignore refresh failures here; the caller updates the matching active user directly.
      try { await refreshCurrentUser(session.accessToken) } catch { /* confirmation already succeeded */ }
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
      if (!readApiSession()) listener(null)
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
async function refreshCurrentUser(expectedToken?: string | null): Promise<AuthUser> {
  const token = expectedToken ?? readApiSession()?.accessToken ?? null
  const data = await apiRequest<MeResult>(ApiRoute.auth.me)
  if (!isSameSession(token)) {
    throw new Error('Your session ended. Sign in again.')
  }
  const user = mergeEmailVerified(data)
  notifyApiAuthChange(user)
  return user
}

/** Re-read /auth/me to pick up emailVerified without failing the call that already succeeded. */
async function tryRefreshCurrentUser(fallback: AuthUser, expectedToken: string | null, requireActiveSession = false): Promise<AuthUser> {
  try {
    return await refreshCurrentUser(expectedToken)
  } catch (error) {
    if (requireActiveSession && !isSameSession(expectedToken)) throw error
    return fallback
  }
}
