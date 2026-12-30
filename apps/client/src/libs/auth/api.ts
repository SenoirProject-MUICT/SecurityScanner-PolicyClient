import { apiRequest, ApiRoute, fileUploadForm, HttpMethod } from '@/libs/api/client'
import { MfaChallengeError, type MfaPendingSignInStep, type MfaMethod } from '@/libs/two-step/types'
import { useMaintenanceStore } from '@/stores/maintenance-store'
import {
  apiSessionChangedEvent,
  apiSessionStorageKey,
  bumpApiSessionEpoch,
  captureApiSession,
  clearApiSession,
  handleApiSessionStorageChange,
  isSameApiSession,
  notifyApiAuthChange,
  parseApiSessionAccessToken,
  readApiSession,
  saveApiSession,
  type SessionSnapshot,
} from './session'
import type { AuthCapabilities, AuthService, AuthUser, DevicePage } from './types'

type AuthResult = {
  user?: AuthUser
  emailVerified?: boolean
  session?: { accessToken: string; refreshToken: string; expiresAt: number } | null
  step?: MfaPendingSignInStep
  pendingToken?: string
  expiresAt?: string
  methods?: MfaMethod[]
}
type MeResult = { user: AuthUser; emailVerified?: boolean }

function mergeEmailVerified(result: MeResult | (AuthResult & { user: AuthUser })): AuthUser {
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
    if ((result.step === 'mfa' || result.step === 'mfa_re_enroll') && result.pendingToken && result.expiresAt) {
      throw new MfaChallengeError({
        step: result.step,
        pendingToken: result.pendingToken,
        expiresAt: result.expiresAt,
        methods: result.methods,
        email: email.trim(),
      })
    }
    if (!result.session || !result.user) throw new Error('No active session was returned. Try signing in again.')
    saveApiSession(result.session)
    const snapshot = captureApiSession()
    notifyApiAuthChange(result.user)
    return tryRefreshCurrentUser(result.user, snapshot)
  },
  async signUp(email, password, name, registration) {
    const result = await apiRequest<AuthResult>(ApiRoute.auth.signUp, { method: HttpMethod.Post, data: { email, password, name, ...registration } }, false)
    if (!result.session || !result.user) {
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
    const snapshot = captureApiSession()
    try { await apiRequest<void>(ApiRoute.auth.signOut, { method: HttpMethod.Post, timeout: 3000 }) }
    finally {
      if (isSameApiSession(snapshot)) {
        clearApiSession()
        notifyApiAuthChange(null)
      }
    }
    if (readApiSession()) throw new Error('Your session ended. Sign in again.')
  },
  subscribe(listener) {
    const handler = (event: Event) => listener((event as CustomEvent<AuthUser | null>).detail)
    let maintenanceRetry: SessionSnapshot | null = null
    let noticedToken: string | undefined
    const loadCurrentUser = () => {
      const snapshot = captureApiSession()
      if (!snapshot) return
      void apiAuthService.getCurrentUser().catch(() => {
        if (!isSameApiSession(snapshot)) return
        if (useMaintenanceStore.getState().active) maintenanceRetry = snapshot
        else listener(null, true)
      })
    }
    const stopMaintenanceListener = useMaintenanceStore.subscribe((state, previous) => {
      if (state.active || !previous.active) return
      const snapshot = maintenanceRetry
      maintenanceRetry = null
      if (isSameApiSession(snapshot)) loadCurrentUser()
    })
    const switchSession = () => {
      maintenanceRetry = null
      notifyApiAuthChange(null)
      loadCurrentUser()
    }
    const earlySwitch = () => {
      noticedToken = readApiSession()?.accessToken
      bumpApiSessionEpoch()
      switchSession()
    }
    const storageHandler = (event: StorageEvent) => {
      if (event.key !== null && event.key !== apiSessionStorageKey) return
      // An outgoing request may already have started the switch for this storage write.
      if (noticedToken && noticedToken === parseApiSessionAccessToken(event.newValue)
        && noticedToken === readApiSession()?.accessToken) {
        noticedToken = undefined
        return
      }
      if (event.key === null) bumpApiSessionEpoch()
      else if (handleApiSessionStorageChange(event.oldValue, event.newValue)) return
      switchSession()
    }
    window.addEventListener('policy-desk:api-auth', handler)
    window.addEventListener(apiSessionChangedEvent, earlySwitch)
    window.addEventListener('storage', storageHandler)
    return {
      unsubscribe: () => {
        window.removeEventListener('policy-desk:api-auth', handler)
        window.removeEventListener(apiSessionChangedEvent, earlySwitch)
        window.removeEventListener('storage', storageHandler)
        stopMaintenanceListener()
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
