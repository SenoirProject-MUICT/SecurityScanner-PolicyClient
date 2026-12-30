import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiTwoStepService, type TwoStepService } from './api'
import { mockTwoStepService } from './mock'

export type * from './types'
export type { TwoStepService } from './api'

/**
 * Use localStorage-backed mock handlers in mock mode unless tests explicitly opt into
 * network interception (`zentra.mock.mfa.mode = 'network'`).
 */
export function isLocalMockTwoStep(): boolean {
  if (useRuntimeModeStore.getState().isProd) return false
  try {
    return window.localStorage.getItem('zentra.mock.mfa.mode') !== 'network'
  } catch {
    return true
  }
}

const active = () => (isLocalMockTwoStep() ? mockTwoStepService : apiTwoStepService)

export const twoStepService: TwoStepService = {
  getStatus: () => active().getStatus(),
  createConfirmation: (input) => active().createConfirmation(input),
  startEnrollment: (confirmationToken) => active().startEnrollment(confirmationToken),
  confirmEnrollment: (enrollmentId, code) => active().confirmEnrollment(enrollmentId, code),
  verifyStepUp: (code, method) => active().verifyStepUp(code, method),
  regenerateBackupCodes: (proof) => active().regenerateBackupCodes(proof),
  disable: (proof) => active().disable(proof),
  cancelOwnRecovery: (input) => active().cancelOwnRecovery(input),
  verifyPendingSignIn: (pendingToken, code, method) => active().verifyPendingSignIn(pendingToken, code, method),
  cancelPendingSignIn: (pendingToken) => active().cancelPendingSignIn(pendingToken),
  startPendingReEnrollment: (pendingToken) => active().startPendingReEnrollment(pendingToken),
  confirmPendingReEnrollment: (pendingToken, enrollmentId, code) => active().confirmPendingReEnrollment(pendingToken, enrollmentId, code),
  requestHelp: (email) => active().requestHelp(email),
  cancelRecoveryByVeto: (cancelToken) => active().cancelRecoveryByVeto(cancelToken),
  setWorkspaceMfaRequirement: (workspaceId, required) => active().setWorkspaceMfaRequirement(workspaceId, required),
  lookupRecoveryTarget: (input) => active().lookupRecoveryTarget(input),
  listRecoveryRequests: (state, limit) => active().listRecoveryRequests(state, limit),
  createRecoveryRequest: (input) => active().createRecoveryRequest(input),
  cancelRecoveryRequestAsOwner: (requestId, input) => active().cancelRecoveryRequestAsOwner(requestId, input),
}
