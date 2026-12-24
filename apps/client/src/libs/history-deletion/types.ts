/** Who deleted a repository's kept history, and when: what an old link to it can still say. */
export type HistoryDeletion = { repository_id: string; repository_name: string; deleted_by_name: string | null; deleted_at: string }

/** An old link names its repository, or only a review. */
export type DeletionTarget = { repositoryId: string } | { reviewId: string }

export type HistoryDeletionRepository = {
  /** The owner's permanent delete. Asking again once it is gone succeeds. */
  delete(workspaceId: string, repositoryId: string, name: string): Promise<void>
  /** Null when nobody deleted it. */
  find(workspaceId: string, target: DeletionTarget): Promise<HistoryDeletion | null>
}
