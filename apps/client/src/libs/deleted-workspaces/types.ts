export type DeletedWorkspaceState = 'deleted' | 'purging'

export type DeletedWorkspace = {
  id: string
  name: string
  /** ISO time the workspace moved to Deleted workspaces. */
  deletedAt: string
  /** ISO time the inclusive 30-day restore window closes. */
  purgeAfter: string
  state: DeletedWorkspaceState
  revision: number
}

export type DeletedWorkspacePage = {
  items: DeletedWorkspace[]
  nextCursor: string | null
}

export type RestoreWorkspaceInput = {
  revision?: number
  /** Optional new name; the same trim and 1–100 character rule as other workspace names. */
  name?: string
}

export type RestoredWorkspace = {
  workspaceId: string
  name: string
  state: 'active'
  revision: number
  integrationState: 'paused' | 'none' | string
}

export type DeletedWorkspaceService = {
  listDeleted(options?: { cursor?: string | null; limit?: number }): Promise<DeletedWorkspacePage>
  restore(workspaceId: string, input?: RestoreWorkspaceInput): Promise<RestoredWorkspace>
}
