export type WorkspaceSettings = {
  /** When off, saving a policy publishes it; submit, approve and reject are unavailable. */
  policyReviewEnabled: boolean
  canManage: boolean
  /** Policies that turning review off would return to draft. */
  pendingCount: number
  rejectedCount: number
}

export type PolicyReviewUpdate = { policyReviewEnabled: boolean; returnedToDraftCount: number }

export type WorkspaceSettingsRepository = {
  get(workspaceId: string): Promise<WorkspaceSettings>
  setPolicyReview(workspaceId: string, enabled: boolean): Promise<PolicyReviewUpdate>
}
