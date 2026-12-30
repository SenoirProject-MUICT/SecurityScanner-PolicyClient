import { apiRequest, ApiRoute, HttpMethod } from '@/libs/api/client'
import { captureApiSession, clearApiSession, isSameApiSession, notifyApiAuthChange, saveApiSession } from '@/libs/auth/session'
import type { AuthUser } from '@/libs/auth/types'
import type {
  CreateRecoveryInput,
  MfaActionConfirmation,
  MfaBackupCodesResult,
  MfaConfirmationAction,
  MfaEnrollmentConfirm,
  MfaEnrollmentStart,
  MfaHelpReceipt,
  MfaMethod,
  MfaSessionReply,
  MfaStatus,
  MfaVerifyResult,
  RecoveryLookupResult,
  RecoveryRequestItem,
  RecoveryRequestState,
  WorkspaceMfaSetting,
} from './types'

function finalizeSession(result: MfaSessionReply<AuthUser>): AuthUser {
  if (!result.session) throw new Error('No active session was returned. Try signing in again.')
  saveApiSession(result.session)
  captureApiSession()
  const user = result.emailVerified === undefined ? result.user : { ...result.user, emailVerified: result.emailVerified }
  notifyApiAuthChange(user)
  return user
}

export const apiTwoStepService = {
  getStatus: () => apiRequest<MfaStatus>(ApiRoute.auth.meMfa),

  createConfirmation: (input: {
    action: MfaConfirmationAction
    currentPassword: string
    code?: string
    method?: MfaMethod
  }) =>
    apiRequest<MfaActionConfirmation>(ApiRoute.auth.meMfaConfirmation, {
      method: HttpMethod.Post,
      data: input,
    }),

  startEnrollment: (confirmationToken?: string) =>
    apiRequest<MfaEnrollmentStart>(ApiRoute.auth.meMfaEnroll, {
      method: HttpMethod.Post,
      data: confirmationToken ? { confirmationToken } : {},
    }),

  confirmEnrollment: (enrollmentId: string, code: string) =>
    apiRequest<MfaEnrollmentConfirm>(ApiRoute.auth.meMfaConfirm, {
      method: HttpMethod.Post,
      data: { enrollmentId, code },
    }),

  verifyStepUp: (code: string, method: MfaMethod = 'totp') =>
    apiRequest<MfaVerifyResult>(ApiRoute.auth.meMfaVerify, {
      method: HttpMethod.Post,
      data: { code, method },
    }),

  regenerateBackupCodes: (proof: { code?: string; confirmationToken?: string }) =>
    apiRequest<MfaBackupCodesResult>(ApiRoute.auth.meMfaBackupCodes, {
      method: HttpMethod.Post,
      data: proof,
    }),

  async disable(proof: { code?: string; confirmationToken?: string }): Promise<void> {
    const snapshot = captureApiSession()
    await apiRequest<void>(ApiRoute.auth.meMfaDisable, {
      method: HttpMethod.Post,
      data: proof,
    })
    if (isSameApiSession(snapshot)) {
      clearApiSession()
      notifyApiAuthChange(null)
    }
  },

  cancelOwnRecovery: (input: { caseId: string; revision?: number; reason?: string }) =>
    apiRequest<void>(ApiRoute.auth.meMfaRecoveryCancel, {
      method: HttpMethod.Post,
      data: input,
    }),

  // Pending sign-in MFA endpoints (public, scoped to pendingToken)
  async verifyPendingSignIn(pendingToken: string, code: string, method: MfaMethod = 'totp'): Promise<AuthUser> {
    const result = await apiRequest<MfaSessionReply<AuthUser>>(
      ApiRoute.auth.mfaVerify,
      { method: HttpMethod.Post, data: { pendingToken, code, method } },
      false,
    )
    return finalizeSession(result)
  },

  cancelPendingSignIn: (pendingToken: string) =>
    apiRequest<void>(ApiRoute.auth.mfaCancel, { method: HttpMethod.Post, data: { pendingToken } }, false),

  startPendingReEnrollment: (pendingToken: string) =>
    apiRequest<MfaEnrollmentStart>(
      ApiRoute.auth.mfaEnrollStart,
      { method: HttpMethod.Post, data: { pendingToken } },
      false,
    ),

  async confirmPendingReEnrollment(
    pendingToken: string,
    enrollmentId: string,
    code: string,
  ): Promise<{ user: AuthUser; backupCodes: string[] }> {
    const result = await apiRequest<MfaSessionReply<AuthUser>>(
      ApiRoute.auth.mfaEnrollConfirm,
      { method: HttpMethod.Post, data: { pendingToken, enrollmentId, code } },
      false,
    )
    const user = finalizeSession(result)
    return { user, backupCodes: result.backupCodes ?? [] }
  },

  requestHelp: (email: string) =>
    apiRequest<MfaHelpReceipt>(ApiRoute.auth.mfaHelp, { method: HttpMethod.Post, data: { email } }, false),

  cancelRecoveryByVeto: (cancelToken: string) =>
    apiRequest<void>(
      ApiRoute.auth.mfaRecoveryVetoCancel,
      { method: HttpMethod.Post, data: { cancelToken } },
      false,
    ),

  setWorkspaceMfaRequirement: (workspaceId: string, required: boolean) =>
    apiRequest<WorkspaceMfaSetting>(ApiRoute.workspaces.mfaSetting(workspaceId), {
      method: HttpMethod.Patch,
      data: { required },
    }),

  lookupRecoveryTarget: (input: { email: string; currentPassword: string; totpCode?: string }) =>
    apiRequest<RecoveryLookupResult>(ApiRoute.platform.accountRecoveryLookup, {
      method: HttpMethod.Post,
      data: input,
    }),

  listRecoveryRequests: (state?: RecoveryRequestState | null, limit = 50) =>
    apiRequest<{ items: RecoveryRequestItem[] }>(ApiRoute.platform.accountRecovery, {
      params: { ...(state ? { state } : {}), limit },
    }),

  createRecoveryRequest: (input: CreateRecoveryInput) =>
    apiRequest<RecoveryRequestItem>(ApiRoute.platform.accountRecovery, {
      method: HttpMethod.Post,
      data: input,
    }),

  cancelRecoveryRequestAsOwner: (requestId: string, input: { reason?: string; revision?: number }) =>
    apiRequest<void>(ApiRoute.platform.accountRecoveryCancel(requestId), {
      method: HttpMethod.Post,
      data: input,
    }),
}

export type TwoStepService = typeof apiTwoStepService
