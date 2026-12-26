export type WorkspaceSettings = {
  /** When off, saving a policy publishes it; submit, approve and reject are unavailable. */
  policyReviewEnabled: boolean
  canManage: boolean
  /** Policies that turning review off would return to draft. */
  pendingCount: number
  rejectedCount: number
  /** The workspace's banner image, or null when it has none. */
  bannerUrl: string | null
  bannerIconUrl?: string | null
  bannerPlaceholder?: string | null
}

export type PolicyReviewUpdate = { policyReviewEnabled: boolean; returnedToDraftCount: number }

export type WorkspaceSettingsRepository = {
  get(workspaceId: string): Promise<WorkspaceSettings>
  setPolicyReview(workspaceId: string, enabled: boolean): Promise<PolicyReviewUpdate>
}
