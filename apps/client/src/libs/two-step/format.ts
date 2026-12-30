import { formatBangkokDateTime as formatSharedBangkokDateTime } from '../format/dates.ts'
import type { MfaPendingSignIn, RecoveryRequestState, RecoveryVerificationMethod } from './types'

/** Group a Base32 setup key in 4-character blocks for easier manual entry. */
export function formatSetupKey(secret: string): string {
  const cleaned = secret.replace(/\s+/g, '').toUpperCase()
  return cleaned.replace(/(.{4})(?=.)/g, '$1 ')
}

/** Strip spaces and non-digits from a 6-digit authenticator code. */
export function normalizeTotpCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6)
}

/** Normalize backup code entry (uppercase, trimmed, preserve dashes). */
export function normalizeBackupCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '')
}

export function isValidTotpCode(value: string): boolean {
  return /^\d{6}$/.test(normalizeTotpCode(value))
}

export function formatBackupCodesFile(codes: string[]): string {
  return [
    'Zentra backup codes',
    'Each code works once. Keep this file somewhere separate from your phone.',
    '',
    ...codes,
    '',
  ].join('\n')
}

export function formatBangkokDateTime(iso: string | null | undefined, locale = 'en-GB'): string {
  if (!iso) return ''
  const formatted = formatSharedBangkokDateTime(iso, locale)
  return formatted ? `${formatted} ICT` : ''
}

export function formatRemainingCountdown(targetIso: string | null | undefined, nowMs = Date.now()): string {
  if (!targetIso) return ''
  const targetMs = new Date(targetIso).getTime()
  if (Number.isNaN(targetMs)) return ''
  const seconds = Math.max(0, Math.ceil((targetMs - nowMs) / 1000))
  if (seconds === 0) return '00:00:00'
  const hrs = Math.floor(seconds / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  return [hrs, mins, secs].map((part) => String(part).padStart(2, '0')).join(':')
}

export const VERIFICATION_METHOD_VALUES: RecoveryVerificationMethod[] = [
  'in_person',
  'directory_phone',
  'manager_hr',
  'secondary_channel',
]

export const RECOVERY_STATE_VALUES: RecoveryRequestState[] = [
  'scheduled',
  'applying',
  'completed',
  'cancelled',
]

/** In-memory holder for pending sign-in MFA state so tokens never touch storage or URLs. */
let currentPendingSignIn: MfaPendingSignIn | null = null

export function setPendingSignIn(pending: MfaPendingSignIn | null): void {
  currentPendingSignIn = pending
}

export function getPendingSignIn(): MfaPendingSignIn | null {
  return currentPendingSignIn
}

export function clearPendingSignIn(): void {
  currentPendingSignIn = null
}

/**
 * In-memory handoff when a user enters a backup code during sign-in and wants
 * to immediately open Settings → Security to replace their authenticator.
 */
let backupSignInNoticeRemaining: number | null = null

export function setBackupSignInNotice(remaining: number | null): void {
  backupSignInNoticeRemaining = remaining
}

export function consumeBackupSignInNotice(): number | null {
  const value = backupSignInNoticeRemaining
  backupSignInNoticeRemaining = null
  return value
}
