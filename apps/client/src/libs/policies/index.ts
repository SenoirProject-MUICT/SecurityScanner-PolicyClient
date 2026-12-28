import { mockPolicyRepository } from './mock'
import { apiPolicyRepository } from './api'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import type { Policy, PolicyActivity, PolicyApprovalEvent, PolicyBulkRequest, PolicyBulkResult, PolicyExportFile, PolicyExportRequest, PolicyInput, PolicyReadConfirmationSettingResult, PolicyReadConfirmationsReport, PolicyReadConfirmResult, PolicyReadRemindResult, PolicyToggleStatus, PolicyUpdateInput, PolicyVersion } from './types'

export type { Policy, PolicyActivity, PolicyActivityType, PolicyApprovalAction, PolicyApprovalEvent, PolicyBulkAction, PolicyBulkFailure, PolicyBulkItem, PolicyBulkRequest, PolicyBulkResult, PolicyBulkResultCode, PolicyDraftInput, PolicyExportFile, PolicyExportRequest, PolicyFields, PolicyInput, PolicyReadConfirmationSettingResult, PolicyReadConfirmationsReport, PolicyReadConfirmResult, PolicyReaderEntry, PolicyReadRemindResult, PolicySeverity, PolicyStatus, PolicySubmitStatus, PolicyToggleStatus, PolicyUpdateInput, PolicyVersion } from './types'
export { POLICY_SEVERITIES, policySeverity } from './severity'
export { getPolicyLifecycle, isPolicyApproved, policyLifecycleLabels, toDateKey } from './status'

const isProd = useRuntimeModeStore.getState().isProd
const repository = isProd ? apiPolicyRepository : mockPolicyRepository

export const listPolicies = (workspaceId: string): Promise<Policy[]> => repository.list(workspaceId)
export const createPolicy = (input: PolicyInput): Promise<Policy> => repository.create(input)
export const updatePolicy = (id: string, input: PolicyUpdateInput): Promise<Policy> => repository.update(id, input)
export const deletePolicy = (id: string, workspaceId: string): Promise<void> => repository.delete(id, workspaceId)
export const setPolicyStatus = (id: string, status: PolicyToggleStatus, workspaceId: string, localDate: string): Promise<Policy> => repository.setStatus(id, status, workspaceId, localDate)
export const publishPolicy = (id: string, workspaceId: string, localDate: string): Promise<Policy> => repository.publish(id, workspaceId, localDate)
export const submitPolicy = (id: string, workspaceId: string, note = '', expectedVersion?: number): Promise<Policy> => repository.submit(id, workspaceId, note, expectedVersion)
export const approvePolicy = (id: string, workspaceId: string, note: string, expectedVersion: number, localDate: string): Promise<Policy> => repository.approve(id, workspaceId, note, expectedVersion, localDate)
export const rejectPolicy = (id: string, workspaceId: string, note: string, expectedVersion: number): Promise<Policy> => repository.reject(id, workspaceId, note, expectedVersion)
export const listPolicyHistory = (id: string, workspaceId: string): Promise<PolicyApprovalEvent[]> => repository.listHistory(id, workspaceId)
export const listPolicyActivity = (workspaceId: string): Promise<PolicyActivity[]> => repository.listActivity(workspaceId)
export const listPolicyVersions = (id: string, workspaceId: string): Promise<PolicyVersion[]> => repository.listVersions(id, workspaceId)
export const getPolicyVersion = (id: string, version: number, workspaceId: string): Promise<PolicyVersion> => repository.getVersion(id, version, workspaceId)
export const exportPolicies = (workspaceId: string, input: PolicyExportRequest, signal?: AbortSignal): Promise<PolicyExportFile> => repository.export(workspaceId, input, signal)
export const confirmPolicyRead = (id: string, workspaceId: string, expectedVersion: number): Promise<PolicyReadConfirmResult> => repository.confirmRead(id, workspaceId, expectedVersion)
export const setPolicyReadConfirmation = (id: string, workspaceId: string, required: boolean): Promise<PolicyReadConfirmationSettingResult> => repository.setReadConfirmation(id, workspaceId, required)
export const listPolicyReadConfirmations = (id: string, workspaceId: string): Promise<PolicyReadConfirmationsReport> => repository.listReadConfirmations(id, workspaceId)
export const remindPolicyReadConfirmations = (id: string, workspaceId: string): Promise<PolicyReadRemindResult> => repository.remindReadConfirmations(id, workspaceId)
export const bulkChangePolicies = (workspaceId: string, input: PolicyBulkRequest): Promise<PolicyBulkResult[]> => repository.bulkChange(workspaceId, input)
