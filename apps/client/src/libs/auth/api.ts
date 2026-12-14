import { apiRequest, ApiRoute, fileUploadForm, HttpMethod } from '@/libs/api/client'
import { apiSessionStorageKey, clearApiSession, notifyApiAuthChange, readApiSession, saveApiSession } from './session'
import type { AuthService, AuthUser } from './types'

type AuthResult = { user: AuthUser; session: { accessToken: string; refreshToken: string; expiresAt: number } | null }

export const apiAuthService: AuthService = {
  async getCurrentUser() {
    if (!readApiSession()) return null
    try {
      const { user } = await apiRequest<{ user: AuthUser }>(ApiRoute.auth.me)
      notifyApiAuthChange(user)
      return user
    } catch (error) {
      clearApiSession()
      notifyApiAuthChange(null)
      throw error
    }
  },
  async signIn(email, password) {
    const result = await apiRequest<AuthResult>(ApiRoute.auth.signIn, { method: HttpMethod.Post, data: { email, password } }, false)
    if (!result.session) throw new Error('No active session was returned. Try signing in again.')
    saveApiSession(result.session)
    notifyApiAuthChange(result.user)
    return result.user
  },
  async signUp(email, password, name) {
    const result = await apiRequest<AuthResult>(ApiRoute.auth.signUp, { method: HttpMethod.Post, data: { email, password, name } }, false)
    if (result.session) saveApiSession(result.session)
    notifyApiAuthChange(result.session ? result.user : null)
    return result.session ? result.user : null
  },
  async updateProfile(name) {
    const { user } = await apiRequest<{ user: AuthUser }>(ApiRoute.auth.me, { method: HttpMethod.Patch, data: { name } })
    notifyApiAuthChange(user)
    return user
  },
  async uploadAvatar(file) {
    const { user } = await apiRequest<{ user: AuthUser }>(ApiRoute.me.avatar, { method: HttpMethod.Post, data: fileUploadForm(file) })
    notifyApiAuthChange(user)
    return user
  },
  async deleteAvatar() {
    const { user } = await apiRequest<{ user: AuthUser }>(ApiRoute.me.avatar, { method: HttpMethod.Delete })
    notifyApiAuthChange(user)
    return user
  },
  async signOut() {
    try { await apiRequest<void>(ApiRoute.auth.signOut, { method: HttpMethod.Post }) }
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
