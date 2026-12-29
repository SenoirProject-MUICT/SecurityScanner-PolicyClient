import type { EmailInvite, EmailInviteServiceName } from './types'
import { formatMonthDayAutoYear, formatMonthDayLongAutoYear } from '../format/index.ts'
import i18n from '../i18n/index.ts'

export const INVITE_TOKEN_SESSION_KEY = 'zentra.pending-invite-token'
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

/** Reads a valid invite token strictly from the URL fragment (`#token=...`). */
export function readInviteTokenFromHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return null
  const token = new URLSearchParams(raw).get('token')?.trim() ?? ''
  return INVITE_TOKEN_PATTERN.test(token) ? token : null
}

let preserveTokenOnNextAuthClear = false

/** Lets "Sign out and continue" keep the pending invite token across the single auth transition. */
export function preservePendingInviteTokenOnce(): void {
  preserveTokenOnNextAuthClear = true
}

export function consumePreservedPendingInviteToken(): boolean {
  const preserve = preserveTokenOnNextAuthClear
  preserveTokenOnNextAuthClear = false
  return preserve
}

/** Removes the URL fragment from the address bar without triggering a reload or navigation. */
export function clearInviteHashFromUrl(): void {
  if (typeof window === 'undefined' || !window.location.hash) return
  try {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`)
  } catch {
    // Ignore history API restrictions in unusual environments.
  }
}

export function savePendingInviteToken(token: string): void {
  if (!INVITE_TOKEN_PATTERN.test(token)) return
  try {
    window.sessionStorage.setItem(INVITE_TOKEN_SESSION_KEY, token)
  } catch {
    // Ignore storage unavailability; the token stays in memory for this view.
  }
}

export function readPendingInviteToken(): string | null {
  try {
    const token = window.sessionStorage.getItem(INVITE_TOKEN_SESSION_KEY) ?? ''
    return INVITE_TOKEN_PATTERN.test(token) ? token : null
  } catch {
    return null
  }
}

export function clearPendingInviteToken(): void {
  preserveTokenOnNextAuthClear = false
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(INVITE_TOKEN_SESSION_KEY)
  } catch {
    // Ignore storage unavailability.
  }
}

export { isUnencryptedPage as isPlainHttpInviteEnvironment } from '../platform/connection.ts'

/** Display masked email addresses using two dots, matching the approved design. */
export function formatMaskedEmail(maskedEmail: string): string {
  return maskedEmail.replace(/\*+/g, '••')
}

/** Returns true only when the signed-in email obviously cannot match the server's masked address. */
export function isMaskedEmailMismatch(userEmail: string, maskedEmail: string): boolean {
  const email = userEmail.trim().toLowerCase()
  const masked = formatMaskedEmail(maskedEmail).trim().toLowerCase()
  const emailAt = email.indexOf('@')
  const maskedAt = masked.indexOf('@')
  if (emailAt < 1 || maskedAt < 1) return false
  const emailDomain = email.slice(emailAt + 1)
  const maskedDomain = masked.slice(maskedAt + 1)
  if (emailDomain !== maskedDomain) return true
  return email[0] !== masked[0]
}

export function inviteEmailServiceName(service?: EmailInviteServiceName | null): string {
  if (service === 'Other') return i18n.t('workspaces.invite.lib.mailServer')
  if (service === 'Brevo' || service === 'Resend' || service === 'Amazon SES') return service
  return i18n.t('workspaces.invite.lib.emailService')
}

export function inviteEmailFailureBadge(service?: EmailInviteServiceName | null): string {
  if (service === 'Other') return i18n.t('workspaces.invite.lib.badgeMailServer')
  if (service === 'Brevo' || service === 'Resend' || service === 'Amazon SES') return i18n.t('workspaces.invite.lib.badgeService', { service })
  return i18n.t('workspaces.invite.lib.badgeEmailService')
}

export function inviteEmailFailureCopy(
  service: EmailInviteServiceName | null | undefined,
  failureCode: string | null | undefined,
  email: string,
): { heading: string; dialogTip: string; rowTip: string } {
  const name = inviteEmailServiceName(service)
  const heading = failureCode === 'recipient_rejected'
    ? i18n.t('workspaces.invite.lib.headingRecipient', { name, email })
    : i18n.t('workspaces.invite.lib.headingGeneral', { name })
  return {
    heading,
    dialogTip: i18n.t('workspaces.invite.lib.dialogTip', { name }),
    rowTip: i18n.t('workspaces.invite.lib.rowTip', { name }),
  }
}

export function inviteRateLimitMessage(retryAfterSeconds?: number): string {
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    if (retryAfterSeconds >= 20 * 3600) {
      return i18n.t('workspaces.invite.lib.rateTomorrow')
    }
    if (retryAfterSeconds >= 3600) {
      const hours = Math.max(1, Math.ceil(retryAfterSeconds / 3600))
      return i18n.t(hours === 1 ? 'workspaces.invite.lib.rateHourOne' : 'workspaces.invite.lib.rateHourMany', { hours })
    }
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60))
    return i18n.t(minutes === 1 ? 'workspaces.invite.lib.rateMinuteOne' : 'workspaces.invite.lib.rateMinuteMany', { minutes })
  }
  return i18n.t('workspaces.invite.lib.rateLater')
}

export function inviteCreateErrorMessage(error: unknown): string {
  const status = error && typeof error === 'object' && 'status' in error ? (error as { status?: number }).status : undefined
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: string }).code : undefined
  const retryAfterSeconds = error && typeof error === 'object' && 'retryAfterSeconds' in error
    ? (error as { retryAfterSeconds?: number }).retryAfterSeconds
    : undefined

  if (status === 429 || code === 'rate_limited') return inviteRateLimitMessage(retryAfterSeconds)
  if (code === 'membership_exists') return i18n.t('workspaces.invite.lib.alreadyMember')
  if (code === 'invite_exists') return i18n.t('workspaces.invite.lib.inviteExists')
  if (code === 'validation_error' || status === 422) return i18n.t('workspaces.invite.lib.validEmail')
  if (code === 'email_unavailable') return i18n.t('workspaces.invite.lib.emailUnavailable')
  if (error instanceof Error && error.message) return error.message
  return i18n.t('workspaces.invite.lib.tryAgain')
}

export function isOpenInvite(invite: EmailInvite): boolean {
  return invite.status === 'pending' || invite.status === 'expired'
}

export function isInviteExpired(invite: EmailInvite): boolean {
  return invite.status === 'expired' || (invite.status === 'pending' && Date.parse(invite.expiresAt) <= Date.now())
}

export function inviteShortDate(iso: string): string {
  return formatMonthDayAutoYear(iso)
}

export function inviteLongDate(iso: string): string {
  return formatMonthDayLongAutoYear(iso)
}

export function inviteDayLabel(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  return sameDay ? 'today' : inviteShortDate(iso)
}

export function isSafeRelativeRedirect(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
}
