import type { AuthCapabilities, AuthEmailLinkState, AuthService, AuthUser, Device } from './types'
import { failMockRequest, failMockUpload, simulateMockLoading, simulateMockUpload } from '@/libs/mock-delay'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH, PASSWORD_BYTE_LIMIT_MESSAGE } from './password'
import { ApiError } from '@/libs/api/client'
import { MfaChallengeError } from '@/libs/two-step/types'
import { DEFAULT_MAINTENANCE_MESSAGE, useMaintenanceStore } from '@/stores/maintenance-store'
import { clearRecentSearches } from '@/libs/search/recent'

const storageKey = 'policy-desk.mock-auth.v1'
const devicesKey = 'zentra.mock.devices'
const emailVerifiedKey = 'zentra.mock.auth.emailVerified'
const capabilitiesKey = 'zentra.mock.auth.capabilities'
const capabilitiesErrorKey = 'zentra.mock.auth.capabilities.error'
const passwordResetErrorKey = 'zentra.mock.passwordReset.error'
const emailConfirmErrorKey = 'zentra.mock.emailConfirm.error'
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
  async getCurrentUser() {
    await simulateMockLoading('auth-current-user')
    const session = readSession()
    if (!session) return null
    const flag = window.localStorage.getItem(emailVerifiedKey)
    if (flag === 'unknown') return session
    return { ...session, emailVerified: flag === '1' }
  },
  async getCapabilities(): Promise<AuthCapabilities> {
    await simulateMockLoading('auth-capabilities')
    if (window.localStorage.getItem(capabilitiesErrorKey) === '1') {
      throw new ApiError('Capabilities are unavailable.', 503)
    }
    const override = window.localStorage.getItem(capabilitiesKey)
    if (override) {
      try {
        const parsed = JSON.parse(override) as Partial<AuthCapabilities>
        const emailLinkState: AuthEmailLinkState = parsed.emailLinkState === 'off' || parsed.emailLinkState === 'https_required' ? parsed.emailLinkState : 'available'
        return {
          registration: parsed.registration === 'inviteOrCode' ? 'inviteOrCode' : 'open',
          registrationPolicyAvailable: parsed.registrationPolicyAvailable ?? true,
          emailLinkState,
          passwordRecovery: parsed.passwordRecovery ?? (emailLinkState === 'available' ? 'email' : 'contactPlatformOwner'),
        }
      } catch { /* fall through to email settings / default */ }
    }
    const rawEmail = window.localStorage.getItem('zentra.mock.platform.email')
    let emailLinkState: AuthEmailLinkState = 'off'
    if (rawEmail) {
      try {
        const parsed = JSON.parse(rawEmail) as { activeServiceId?: string | null; emailLinkState?: string }
        if (parsed.emailLinkState === 'https_required') emailLinkState = 'https_required'
        else if (parsed.activeServiceId && parsed.emailLinkState === 'available') emailLinkState = 'available'
      } catch { /* ignore malformed mock email config */ }
    }
    let registration: AuthCapabilities['registration'] = 'open'
    try {
      const flags = JSON.parse(window.localStorage.getItem('zentra.mock.platform.flags') ?? '{}')
      const flag = flags.openRegistration
      if (flag === false || flag?.enabled === false) registration = 'inviteOrCode'
    } catch { registration = 'inviteOrCode' }
    return {
      registration,
      registrationPolicyAvailable: true,
      emailLinkState,
      passwordRecovery: !rawEmail || emailLinkState === 'available' ? 'email' : 'contactPlatformOwner',
    }
  },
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
    // Mock MFA gate: triggered when status has enrolled=true or mustReEnroll=true (or forceChallenge flag).
    try {
      const mfaRaw = window.localStorage.getItem('zentra.mock.mfa.status')
      const mfa = mfaRaw ? (JSON.parse(mfaRaw) as { enrolled?: boolean; mustReEnroll?: boolean; requiredByPlatform?: boolean }) : null
      const force = window.localStorage.getItem('zentra.mock.mfa.signInChallenge')
      if (force === 're_enroll' || mfa?.mustReEnroll || (mfa?.requiredByPlatform && !mfa?.enrolled)) {
        window.localStorage.setItem('zentra.mock.mfa.pendingUser', JSON.stringify(user))
        rememberPassword(user.id, password)
        throw new MfaChallengeError({
          step: 'mfa_re_enroll',
          pendingToken: 'b'.repeat(64),
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          email: normalizedEmail,
        })
      }
      if (force === 'mfa' || mfa?.enrolled) {
        window.localStorage.setItem('zentra.mock.mfa.pendingUser', JSON.stringify(user))
        rememberPassword(user.id, password)
        throw new MfaChallengeError({
          step: 'mfa',
          pendingToken: 'a'.repeat(64),
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          methods: ['totp', 'backup_code'],
          email: normalizedEmail,
        })
      }
    } catch (cause) {
      if (cause instanceof MfaChallengeError) throw cause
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
  async requestEmailConfirmation() {
    const current = readSession()
    if (!current) throw new ApiError('Sign in to continue.', 401)
    await simulateMockLoading('email-confirmation-request')
    const forced = window.localStorage.getItem(emailConfirmErrorKey)
    if (forced === 'rate_limited') throw new ApiError('Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: 3600 })
    if (forced === 'email_unavailable') throw new ApiError('Email confirmation is off.', 409, { code: 'email_unavailable' })
    const rawEmail = window.localStorage.getItem('zentra.mock.platform.email')
    if (rawEmail) {
      try {
        const parsed = JSON.parse(rawEmail) as { activeServiceId?: string | null; emailLinkState?: string }
        if (!parsed.activeServiceId || parsed.emailLinkState !== 'available') {
          throw new ApiError('Email confirmation is off.', 409, { code: 'email_unavailable' })
        }
      } catch (cause) {
        if (cause instanceof ApiError) throw cause
      }
    }
  },
  async completeEmailConfirmation(token) {
    const current = readSession()
    if (!current) throw new ApiError('Sign in to continue.', 401)
    await simulateMockLoading('email-confirmation-complete')
    const forced = window.localStorage.getItem(emailConfirmErrorKey)
    if (forced === 'email_unavailable') throw new ApiError('Email confirmation is off.', 409, { code: 'email_unavailable' })
    if (forced === 'rate_limited') throw new ApiError('Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: 3600 })
    if (forced === 'confirmation_unavailable' || !/^[0-9a-f]{64}$/.test(token) || token.startsWith('dead')) {
      throw new ApiError('This link is unavailable.', 404, { code: 'confirmation_unavailable' })
    }
    const rawEmail = window.localStorage.getItem('zentra.mock.platform.email')
    if (rawEmail) {
      try {
        const parsed = JSON.parse(rawEmail) as { activeServiceId?: string | null; emailLinkState?: string }
        if (!parsed.activeServiceId || parsed.emailLinkState !== 'available') {
          throw new ApiError('Email confirmation is off.', 409, { code: 'email_unavailable' })
        }
      } catch (cause) {
        if (cause instanceof ApiError) throw cause
      }
    }
    window.localStorage.setItem(emailVerifiedKey, '1')
    if (window.localStorage.getItem('zentra.mock.emailConfirm.signOutDuringComplete') === '1') {
      window.localStorage.removeItem('zentra.mock.emailConfirm.signOutDuringComplete')
      writeSession(null)
      notify(null)
      return { emailVerified: true }
    }
    if (window.localStorage.getItem('zentra.mock.emailConfirm.refreshError') === '1') {
      window.localStorage.removeItem('zentra.mock.emailConfirm.refreshError')
      return { emailVerified: true }
    }
    const updated = { ...current, emailVerified: true }
    notify(updated)
    return { emailVerified: true }
  },
  async requestPasswordReset() {
    await simulateMockLoading('password-reset-request')
    const forced = window.localStorage.getItem(passwordResetErrorKey)
    if (forced === 'rate_limited') throw new ApiError('Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: 3600 })
    // Always returns the same success regardless of account existence or email state.
  },
  async completePasswordReset(token, newPassword) {
    await simulateMockLoading('password-reset-complete')
    const forced = window.localStorage.getItem(passwordResetErrorKey)
    if (forced === 'reset_unavailable' || !/^[0-9a-f]{64}$/.test(token)) {
      throw new ApiError('This reset link doesn’t work any more.', 404, { code: 'reset_unavailable' })
    }
    if (forced === 'recovery_in_progress') {
      throw new ApiError('This password is already being changed. Try again in a few minutes.', 409, { code: 'recovery_in_progress' })
    }
    if (forced === 'rate_limited') {
      throw new ApiError('Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: 300 })
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new ApiError('Use at least 8 characters.', 422, { code: 'validation_error', fields: { newPassword: 'Use at least 8 characters.' } })
    }
    if (!isPasswordWithinByteLimit(newPassword)) {
      throw new ApiError(PASSWORD_BYTE_LIMIT_MESSAGE, 422, { code: 'validation_error', fields: { newPassword: PASSWORD_BYTE_LIMIT_MESSAGE } })
    }
    if (forced === 'password_rejected') {
      throw new ApiError('This password doesn’t meet the password rules. Ask for a new link and choose a different one.', 422, { code: 'password_rejected' })
    }
    if (forced === 'temporarily_unavailable') {
      throw new ApiError('We couldn’t save your new password. Try again later with a new link.', 503, { code: 'temporarily_unavailable' })
    }
    if (forced === 'generic_503') {
      throw new ApiError('Server temporarily unavailable. Try again.', 503, { code: 'service_error' })
    }
    if (forced === 'reset_outcome_unknown') {
      throw new ApiError('We couldn’t check if your new password was saved. Try to sign in with it. If that doesn’t work, ask for a new link.', 503, { code: 'reset_outcome_unknown' })
    }
    writeDevices([])
    writeSession(null)
    notify(null)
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
  try {
    const stored = window.localStorage.getItem(storageKey)
    return stored ? JSON.parse(stored) as AuthUser : null
  } catch { return null }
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
