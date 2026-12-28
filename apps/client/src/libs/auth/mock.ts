import type { AuthService, AuthUser, Device } from './types'
import { failMockRequest, failMockUpload, simulateMockLoading, simulateMockUpload } from '@/libs/mock-delay'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH, PASSWORD_BYTE_LIMIT_MESSAGE } from './password'
import { ApiError } from '@/libs/api/client'
import { DEFAULT_MAINTENANCE_MESSAGE, useMaintenanceStore } from '@/stores/maintenance-store'
import { clearRecentSearches } from '@/libs/search/recent'

const storageKey = 'policy-desk.mock-auth.v1'
const devicesKey = 'zentra.mock.devices'
const DEVICE_PAGE_SIZE = 25
/** One-way verifiers for the mock's password check. Kept in memory for this tab, never in storage. */
const passwordVerifiers = new Map<string, string>()
const demoUser: AuthUser = { id: 'mock-demo-user', name: 'Alex Morgan', email: 'alex@zentra.demo', avatarUrl: null }

// The same 429 the API's limiter answers with, reproduced with a smaller limit so tests and the
// demo can reach it quickly. The API's generous numbers live in apps/backend/src/policydesk_api/core/config.py.
const MOCK_FAILURE_LIMIT = 3
const MOCK_RATE_LIMIT_SECONDS = 15 * 60
const failedSignInAttempts = new Map<string, number>()
const failedPasswordChanges = new Map<string, number>()

function rateLimitError(): Error {
  return new ApiError('Too many sign-in attempts. Try again in a few minutes.', 429, { retryAfterSeconds: MOCK_RATE_LIMIT_SECONDS })
}

const avatarLimits = { maxBytes: 10 * 1024 * 1024 }

export const mockAuthService: AuthService = {
  hasStoredSession: () => readSession() !== null,
  async getCurrentUser() { await simulateMockLoading('auth-current-user'); return readSession() },
  async signIn(email, password) {
    const normalizedEmail = email.trim().toLocaleLowerCase()
    if ((failedSignInAttempts.get(normalizedEmail) ?? 0) >= MOCK_FAILURE_LIMIT) throw rateLimitError()
    if (!email.trim() || password.length < 6) {
      failedSignInAttempts.set(normalizedEmail, (failedSignInAttempts.get(normalizedEmail) ?? 0) + 1)
      throw new Error('Enter a valid email and a password with at least 6 characters.')
    }
    // The API's answer for a right password on an address that is not confirmed yet.
    if (normalizedEmail.startsWith('unconfirmed')) {
      failedSignInAttempts.set(normalizedEmail, (failedSignInAttempts.get(normalizedEmail) ?? 0) + 1)
      throw new ApiError('Confirm your email address first, then sign in.', 400)
    }
    const user = normalizedEmail === demoUser.email ? demoUser : {
      id: `mock-${simpleHash(normalizedEmail)}`,
      email: normalizedEmail,
      name: normalizedEmail.split('@')[0].split(/[._-]/).map(capitalize).join(' '),
      avatarUrl: null,
    }
    failedSignInAttempts.delete(normalizedEmail)
    try {
      const maintRaw = window.localStorage.getItem('zentra.mock.platform.maintenance')
      const maint = maintRaw ? (JSON.parse(maintRaw) as { enabled?: boolean; message?: string; backAt?: string | null }) : null
      const ownerId = window.localStorage.getItem('zentra.mock.setup.owner')
      if (maint?.enabled && ownerId !== user.id) {
        const message = maint.message || DEFAULT_MAINTENANCE_MESSAGE
        useMaintenanceStore.getState().activate({ message, backAt: maint.backAt ?? null })
        throw new ApiError(message, 503, { reason: 'maintenance', backAt: maint.backAt ?? null })
      }
    } catch (cause) {
      if (cause instanceof ApiError) throw cause
    }
    const previous = readSession()
    if (previous && previous.id !== user.id) clearRecentSearches()
    writeSession(user)
    rememberPassword(user.id, password)
    notify(user)
    return user
  },
  async signUp(email, password, name) {
    if (!email.trim() || password.length < 6) throw new Error('Enter a valid email and a password with at least 6 characters.')
    const user: AuthUser = { id: `mock-${simpleHash(email.trim().toLocaleLowerCase())}`, email: email.trim().toLocaleLowerCase(), name: name.trim() || 'New member', avatarUrl: null }
    // A test can switch on "confirm your email": sign-up then returns no session, as the API does with confirmation on.
    if (window.localStorage.getItem('zentra.mock.auth.confirmEmail') === '1') return null
    const previous = readSession()
    if (previous && previous.id !== user.id) clearRecentSearches()
    writeSession(user)
    rememberPassword(user.id, password)
    notify(user)
    return user
  },
  async updateProfile(name) {
    const current = readSession()
    if (!current) throw new Error('Sign in before updating your profile.')
    const updated = { ...current, name: name.trim() || current.name }
    writeSession(updated)
    notify(updated)
    return updated
  },
  async uploadAvatar(file, { signal, onProgress } = {}) {
    const current = readSession()
    if (!current) throw new Error('Sign in before updating your profile.')
    await simulateMockUpload('avatar-upload', onProgress)
    failMockUpload('avatar-upload')
    // What the server does after the bytes arrive: it makes its own copy.
    await simulateMockLoading('avatar-processing')
    signal?.throwIfAborted()
    // The server reads the bytes too, never the filename or the browser's content type.
    const bytes = new Uint8Array(await file.arrayBuffer())
    checkImage(bytes)
    const dataUrl = await readFileAsDataUrl(file)
    const updated = { ...current, avatarUrl: dataUrl }
    writeSession(updated)
    notify(updated)
    return updated
  },
  async deleteAvatar() {
    const current = readSession()
    if (!current) throw new Error('Sign in before updating your profile.')
    await simulateMockLoading()
    const updated = { ...current, avatarUrl: null }
    writeSession(updated)
    notify(updated)
    return updated
  },
  async changePassword(currentPassword, newPassword) {
    const current = readSession()
    if (!current) throw new Error('Sign in before changing your password.')
    await simulateMockLoading('change-password')
    if ((failedPasswordChanges.get(current.id) ?? 0) >= MOCK_FAILURE_LIMIT) throw rateLimitError()
    const stored = passwordVerifiers.get(current.id)
    if (stored && simpleHash(currentPassword) !== stored) {
      failedPasswordChanges.set(current.id, (failedPasswordChanges.get(current.id) ?? 0) + 1)
      throw new Error('Current password is incorrect.')
    }
    if (newPassword === currentPassword || (stored && simpleHash(newPassword) === stored)) throw new Error('New password must be different.')
    if (newPassword.length < MIN_PASSWORD_LENGTH) throw new Error('Use at least 8 characters.')
    if (!isPasswordWithinByteLimit(newPassword)) throw new Error(PASSWORD_BYTE_LIMIT_MESSAGE)
    failedPasswordChanges.delete(current.id)
    rememberPassword(current.id, newPassword)
    writeDevices(readDevices().filter((device) => device.isCurrent))
  },
  async signOut() {
    writeSession(null)
    clearRecentSearches()
    notify(null)
  },
  async listDevices(after) {
    await simulateMockLoading('device-sessions')
    failMockRequest('device-sessions')
    const all = readDevices()
    const start = Number(after ?? 0)
    const end = start + DEVICE_PAGE_SIZE
    return { items: all.slice(start, end), nextCursor: end < all.length ? String(end) : null }
  },
  async signOutDevice(sessionId) {
    await simulateMockLoading('revoke-session')
    failMockRequest('revoke-session')
    writeDevices(readDevices().filter((device) => device.isCurrent || device.id !== sessionId))
  },
  async signOutOtherDevices() {
    await simulateMockLoading('revoke-session')
    failMockRequest('revoke-session')
    writeDevices(readDevices().filter((device) => device.isCurrent))
  },
  subscribe(listener: (user: AuthUser | null) => void) {
    const handler = (event: Event) => listener((event as CustomEvent<AuthUser | null>).detail)
    const storageHandler = (event: StorageEvent) => {
      if (event.key !== null && event.key !== storageKey) return
      listener(readSession())
    }
    window.addEventListener('policy-desk:auth', handler)
    window.addEventListener('storage', storageHandler)
    return {
      unsubscribe: () => {
        window.removeEventListener('policy-desk:auth', handler)
        window.removeEventListener('storage', storageHandler)
      },
    }
  },
}

/** The same rules the server enforces, so the mock project behaves like the real one. */
function checkImage(bytes: Uint8Array) {
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  if (bytes.length === 0) throw new Error('The selected file is empty.')
  if (!isPng && !isJpeg && !isWebp) throw new Error('Profile picture must be a PNG, JPEG, or WebP image.')
  if (bytes.length > avatarLimits.maxBytes) throw new Error('Pictures must be 10 MB or smaller.')
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(new Error('The image could not be read. Try another file.')))
    reader.readAsDataURL(file)
  })
}

function readSession(): AuthUser | null {
  try { const stored = window.localStorage.getItem(storageKey); return stored ? JSON.parse(stored) as AuthUser : null } catch { return null }
}
/** Until a test seeds others, the demo account is signed in here only. */
function readDevices(): Device[] {
  try {
    const stored = window.localStorage.getItem(devicesKey)
    if (stored) return JSON.parse(stored) as Device[]
  } catch { /* fall through to this device */ }
  const now = new Date().toISOString()
  return [{ id: 'mock-this-device', deviceLabel: 'Chrome on macOS', createdAt: now, lastActiveAt: now, isCurrent: true }]
}
function writeDevices(devices: Device[]) { window.localStorage.setItem(devicesKey, JSON.stringify(devices)) }
function writeSession(user: AuthUser | null) { if (user) window.localStorage.setItem(storageKey, JSON.stringify(user)); else window.localStorage.removeItem(storageKey) }
function rememberPassword(userId: string, password: string) {
  passwordVerifiers.set(userId, simpleHash(password))
}
function notify(user: AuthUser | null) { window.dispatchEvent(new CustomEvent('policy-desk:auth', { detail: user })) }
function simpleHash(value: string) { let hash = 2166136261; for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619); return (hash >>> 0).toString(36) }
function capitalize(value: string) { return value ? value.charAt(0).toLocaleUpperCase() + value.slice(1) : value }
