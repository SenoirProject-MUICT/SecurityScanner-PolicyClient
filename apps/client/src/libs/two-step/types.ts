export type MfaMethod = 'totp' | 'backup_code'
export type MfaConfirmationAction = 'enroll' | 'replace' | 'backup_codes' | 'disable'
export type RecoveryVerificationMethod = 'in_person' | 'directory_phone' | 'manager_hr' | 'secondary_channel'
export type RecoveryRequestState = 'scheduled' | 'cancelled' | 'applying' | 'completed'

export type PendingRecoverySummary = {
  id: string
  referenceCode: string
  state: RecoveryRequestState
  requestedAt: string
  completesAt: string
  revision: number
}

export type MfaStatus = {
  enrolled: boolean
  hasPending: boolean
  mustReEnroll: boolean
  backupCodesRemaining: number
  setupAllowed: boolean
  requiredByPlatform: boolean
  requiredByWorkspace: boolean
  blockedWorkspaceIds: string[]
  enabledAt: string | null
  verifiedAt: string | null
  backupCodesGeneratedAt: string | null
  revision: number
  pendingRecovery: PendingRecoverySummary | null
}

export type MfaPendingSignInStep = 'mfa' | 'mfa_re_enroll'

export type MfaPendingSignIn = {
  step: MfaPendingSignInStep
  pendingToken: string
  expiresAt: string
  methods?: MfaMethod[]
  /** Email hint carried strictly in memory so the challenge screen can show context. */
  email?: string
}

export type MfaActionConfirmation = {
  confirmationToken: string
  expiresAt: string
}

export type MfaEnrollmentStart = {
  enrollmentId: string
  secret: string
  otpauthUri: string
  expiresAt: string
}

export type MfaEnrollmentConfirm = {
  enabled: true
  backupCodes: string[]
  backupCodesRemaining: number
  revision: number
}

export type MfaBackupCodesResult = {
  backupCodes: string[]
  backupCodesRemaining: number
}

export type MfaVerifyResult = {
  verified: boolean
  method: MfaMethod
  remainingBackupCodes?: number
}

export type MfaHelpReceipt = {
  reference: string
  message: string
  supportContact: string | null
}

export type RecoveryTarget = {
  id: string
  email: string
  name: string
  enrolled: boolean
  mustReEnroll: boolean
  revision: number
}

export type RecoveryLookupResult = {
  target: RecoveryTarget
  activeCase: PendingRecoverySummary | null
  confirmationToken: string
  expiresAt: string
}

export type RecoveryNoticeStatus = {
  bell?: 'sent' | 'failed'
  email?: 'queued' | 'email_unavailable' | 'email_failed' | 'rate_limited'
}

export type RecoveryRequestItem = {
  id: string
  targetUserId: string
  requestedBy?: string
  referenceCode: string
  state: RecoveryRequestState
  verificationMethod?: RecoveryVerificationMethod
  reason?: string
  requestedAt: string
  completesAt: string
  cancelledAt?: string | null
  completedAt?: string | null
  revision: number
  noticeStatus?: RecoveryNoticeStatus | null
}

export type CreateRecoveryInput = {
  targetUserId: string
  confirmationToken: string
  verificationMethod: RecoveryVerificationMethod
  reason: string
  identityChecked: true
  contactNotified: true
}

export type WorkspaceMfaSetting = {
  workspaceId: string
  requireMfa: boolean
}

export type MfaSessionReply<User = { id: string; email: string; name: string; avatarUrl: string | null; emailVerified?: boolean }> = {
  user: User
  emailVerified?: boolean
  session: { accessToken: string; refreshToken: string; expiresAt: number } | null
  backupCodes?: string[]
}

/**
 * Thrown by `authService.signIn` when the server accepts the password and returns
 * HTTP 202 asking for a second-step verification or mandatory authenticator re-enrollment.
 */
export class MfaChallengeError extends Error {
  readonly pending: MfaPendingSignIn

  constructor(pending: MfaPendingSignIn) {
    super(pending.step === 'mfa_re_enroll' ? 'Set up a new authenticator to continue.' : 'Enter your verification code to continue.')
    this.name = 'MfaChallengeError'
    this.pending = pending
  }
}

export function isMfaChallengeError(value: unknown): value is MfaChallengeError {
  return value instanceof MfaChallengeError
}
