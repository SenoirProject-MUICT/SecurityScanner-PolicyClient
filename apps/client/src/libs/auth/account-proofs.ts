import i18n from '@/libs/i18n'
import { clearInviteHashFromUrl, isPlainHttpInviteEnvironment } from '@/libs/workspaces/email-invites'

export const ACCOUNT_PROOF_TOKEN_PATTERN = /^[0-9a-f]{64}$/
export const RESEND_COOLDOWN_SECONDS = 60

/** Reads a 64-char hex proof token strictly from the URL fragment (`#token=...`). */
export function readProofTokenFromHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return null
  const token = new URLSearchParams(raw).get('token')?.trim() ?? ''
  return ACCOUNT_PROOF_TOKEN_PATTERN.test(token) ? token : null
}

/** Removes any URL fragment from the address bar without reloading or navigating. */
export const clearProofHashFromUrl = clearInviteHashFromUrl

/** True on plain http non-loopback hosts where email cannot send and clipboard copy may fail. */
export const isPlainHttpEnvironment = isPlainHttpInviteEnvironment

/**
 * In-memory handoff for email confirmation tokens when a signed-out user opens
 * `/confirm-email#token=...` and must sign in first. Never written to localStorage or sessionStorage.
 */
let pendingConfirmToken: string | null = null

export function setPendingConfirmToken(token: string): void {
  pendingConfirmToken = ACCOUNT_PROOF_TOKEN_PATTERN.test(token) ? token : null
}

export function readPendingConfirmToken(): string | null {
  return pendingConfirmToken
}

export function clearPendingConfirmToken(): void {
  pendingConfirmToken = null
}

/** Formats remaining cooldown seconds as `m:ss` (for example `0:48`). */
export function formatCooldown(seconds: number): string {
  const clamped = Math.max(0, Math.ceil(seconds))
  const mins = Math.floor(clamped / 60)
  const secs = clamped % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function nextCooldownWindow(seconds = RESEND_COOLDOWN_SECONDS): { now: number; end: number } {
  const now = Date.now()
  return { now, end: now + seconds * 1000 }
}

export function getApiErrorMeta(cause: unknown): {
  status?: number
  code?: string
  retryAfterSeconds?: number
  fields?: Record<string, string>
  message: string
} {
  if (!cause || typeof cause !== 'object') {
    return { message: '' }
  }
  const err = cause as {
    status?: unknown
    code?: unknown
    retryAfterSeconds?: unknown
    fields?: unknown
    message?: unknown
  }
  return {
    status: typeof err.status === 'number' ? err.status : undefined,
    code: typeof err.code === 'string' ? err.code : undefined,
    retryAfterSeconds: typeof err.retryAfterSeconds === 'number' && Number.isFinite(err.retryAfterSeconds) ? err.retryAfterSeconds : undefined,
    fields: err.fields && typeof err.fields === 'object' ? (err.fields as Record<string, string>) : undefined,
    message: typeof err.message === 'string' ? err.message : '',
  }
}

export function rateLimitWaitText(retryAfterSeconds?: number, fallback?: string): string {
  if (typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0) {
    if (retryAfterSeconds >= 3600) {
      const hours = Math.max(1, Math.ceil(retryAfterSeconds / 3600))
      return i18n.t(hours === 1 ? 'auth.reset.rateLimited.hourOne' : 'auth.reset.rateLimited.hourMany', { hours })
    }
    const mins = Math.max(1, Math.ceil(retryAfterSeconds / 60))
    return i18n.t(mins === 1 ? 'auth.reset.rateLimited.minuteOne' : 'auth.reset.rateLimited.minuteMany', { minutes: mins })
  }
  return fallback ?? i18n.t('auth.reset.rateLimited.later')
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Temporarily sets `<meta name="referrer" content="no-referrer">` while a proof page is mounted. */
export function installNoReferrerMeta(): (() => void) {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector<HTMLMetaElement>('meta[name="referrer"]')
  if (existing) {
    const previous = existing.getAttribute('content')
    existing.setAttribute('content', 'no-referrer')
    return () => {
      if (previous === null) existing.remove()
      else existing.setAttribute('content', previous)
    }
  }
  const meta = document.createElement('meta')
  meta.setAttribute('name', 'referrer')
  meta.setAttribute('content', 'no-referrer')
  document.head.appendChild(meta)
  return () => { meta.remove() }
}
