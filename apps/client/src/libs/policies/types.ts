import type { WorkspaceRole } from '@/libs/workspaces/types'

export type Policy = {
  id: string
  workspaceId: string
  name: string
  description: string
  labels: string[]
  /** How serious it is if this policy is broken. Read it with `policySeverity`: older data has none. */
  severity?: PolicySeverity
  status: PolicyStatus
  effectiveFrom: string | null
  effectiveUntil: string | null
  ownerId: string
  createdBy: string
  /** Current display name from profiles when the creator is an active member. */
  createdByName?: string
  /** Current workspace role when active; null means former member. */
  createdByRole?: WorkspaceRole | null
  /** The creator's profile picture, when they uploaded one. */
  createdByAvatarUrl?: string | null
  createdAt: string
  updatedAt: string
  /** Increases whenever reviewed content changes, so each approval decision covers one version. */
  version: number
  submittedBy: string | null
  submittedAt: string | null
  /** Read confirmation fields attached by the policy list endpoint for the current user. */
  readConfirmationRequired?: boolean
  readConfirmationVersion?: number
  readConfirmedVersion?: number | null
  readConfirmedAt?: string | null
  needsReadConfirmation?: boolean
}

export type PolicyReadConfirmResult = {
  policyId: string
  workspaceId: string
  policyVersion: number
  confirmedAt: string
  alreadyConfirmed: boolean
}

export type PolicyReadConfirmationSettingResult = {
  policyId: string
  workspaceId: string
  required: boolean
  readConfirmationVersion: number
}

export type PolicyReaderEntry = {
  userId: string
  displayName: string
  role: string
  avatarUrl: string | null
  confirmedVersion: number | null
  confirmedAt: string | null
}

export type PolicyReadConfirmationsReport = {
  policyId: string
  workspaceId: string
  required: boolean
  status: PolicyStatus
  readConfirmationVersion: number
  confirmedCount: number
  totalCount: number
  confirmed: PolicyReaderEntry[]
  pending: PolicyReaderEntry[]
}

export type PolicyReadRemindResult = {
  policyId: string
  workspaceId: string
  readConfirmationVersion: number
  remindedCount: number
  pendingCount: number
  nextRemindAt: string | null
}

/** A stored snapshot of one policy version, newest first from the versions endpoint. */
export type PolicyVersion = {
  id: string
  workspaceId: string
  policyId: string
  version: number
  name: string
  description: string
  labels: string[]
  severity?: PolicySeverity
  effectiveFrom: string | null
  effectiveUntil: string | null
  status: PolicyStatus
  createdBy: string | null
  createdByName: string
  /** Null only for snapshots saved before version history recorded when the version was made. */
  createdAt: string | null
}

export type PolicySeverity = 'low' | 'medium' | 'high'
export type PolicyStatus = 'draft' | 'pending' | 'active' | 'inactive' | 'rejected'
/** Authors keep a draft or save it. With review on, saving submits it; with review off, it publishes. */
export type PolicySubmitStatus = Extract<PolicyStatus, 'draft' | 'pending' | 'active'>
/** Admins switch approved policies on and off. */
export type PolicyToggleStatus = Extract<PolicyStatus, 'active' | 'inactive'>
export type PolicyActivityType = 'added' | 'removed' | 'draft' | 'scheduled'
export type PolicyActivity = { id: string; workspaceId: string; policyId: string; policyName: string; type: PolicyActivityType; occurredAt: string }
export type PolicyApprovalAction = 'submitted' | 'approved' | 'rejected' | 'reopened' | 'deactivated' | 'reactivated' | 'published' | 'returned_to_draft' | 'labels_changed'
export type PolicyApprovalEvent = {
  id: string
  workspaceId: string
  policyId: string
  policyName: string
  policyVersion: number
  action: PolicyApprovalAction
  actorId: string
  actorName: string
  actorAvatarUrl?: string | null
  note: string
  selfApproved: boolean
  occurredAt: string
}
export type PolicyFields = Pick<Policy, 'name' | 'description' | 'labels' | 'severity' | 'effectiveFrom' | 'effectiveUntil'> & { status: PolicySubmitStatus }
/** Context the server needs to record history for a change: the acting user's local date. */
export type ChangeContext = { localDate: string }
/**
 * `pickedLabels` are the names in `labels` chosen from the workspace's existing labels, sent when a
 * policy is created: one that is gone by then is refused. Other new names are created.
 */
export type PolicyInput = PolicyFields & Pick<Policy, 'workspaceId' | 'ownerId' | 'createdBy'> & ChangeContext & { pickedLabels?: string[] }
/**
 * `baseLabels` are the labels the editor loaded. With them, the server applies only the labels added
 * or removed since, so a rename made in the meantime stays. Without them, `labels` replaces the list.
 */
export type PolicyUpdateInput = PolicyInput & { expectedVersion: number; baseLabels?: string[] }
export type PolicyDraftInput = PolicyFields & Pick<PolicyUpdateInput, 'baseLabels' | 'pickedLabels'>
import type { PolicyBulkRequest, PolicyBulkResult } from './bulk'
export type { PolicyBulkAction, PolicyBulkFailure, PolicyBulkItem, PolicyBulkRequest, PolicyBulkResult, PolicyBulkResultCode } from './bulk'
export type PolicyExportRequest = { policyIds?: string[]; localDate?: string }
export type PolicyExportFile = { blob: Blob; filename: string; count: number; missing: number }
export type PolicyRepository = {
  list(workspaceId: string): Promise<Policy[]>
  create(input: PolicyInput): Promise<Policy>
  update(id: string, input: PolicyUpdateInput): Promise<Policy>
  delete(id: string, workspaceId: string): Promise<void>
  setStatus(id: string, status: PolicyToggleStatus, workspaceId: string, localDate: string): Promise<Policy>
  publish(id: string, workspaceId: string, localDate: string): Promise<Policy>
  submit(id: string, workspaceId: string, note: string, expectedVersion?: number): Promise<Policy>
  approve(id: string, workspaceId: string, note: string, expectedVersion: number, localDate: string): Promise<Policy>
  reject(id: string, workspaceId: string, note: string, expectedVersion: number): Promise<Policy>
  listHistory(id: string, workspaceId: string): Promise<PolicyApprovalEvent[]>
  listActivity(workspaceId: string): Promise<PolicyActivity[]>
  listVersions(id: string, workspaceId: string): Promise<PolicyVersion[]>
  getVersion(id: string, version: number, workspaceId: string): Promise<PolicyVersion>
  export(workspaceId: string, input: PolicyExportRequest, signal?: AbortSignal): Promise<PolicyExportFile>
  confirmRead(id: string, workspaceId: string, expectedVersion: number): Promise<PolicyReadConfirmResult>
  setReadConfirmation(id: string, workspaceId: string, required: boolean): Promise<PolicyReadConfirmationSettingResult>
  listReadConfirmations(id: string, workspaceId: string): Promise<PolicyReadConfirmationsReport>
  remindReadConfirmations(id: string, workspaceId: string): Promise<PolicyReadRemindResult>
  bulkChange(workspaceId: string, input: PolicyBulkRequest): Promise<PolicyBulkResult[]>
}
