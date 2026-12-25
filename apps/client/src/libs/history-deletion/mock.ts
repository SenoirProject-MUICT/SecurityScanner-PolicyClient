import { ApiError } from '@/libs/api/client'
import type { DisconnectedRepository } from '@/libs/disconnected-history/types'
import { simulateMockLoading } from '@/libs/mock-delay'
import { removeMockReviews } from '@/libs/scan-reviews/mock'
import { listWorkspaceMembers } from '@/libs/workspaces'
import { isWorkspaceOwner } from '@/libs/workspaces/permissions'
import { useAuthStore } from '@/stores/auth-store'
import type { HistoryDeletion, HistoryDeletionRepository } from './types'

// The mock history's own key. A delete takes the repository out of it and leaves the record.
const storageKey = 'policy-desk.disconnected-history.v1'
type Kept = {
  repositories?: DisconnectedRepository[]
  scans?: { id: string; repository_id: string }[]
  deletions?: (HistoryDeletion & { repository_id: string; review_ids: string[] })[]
  /** Repositories connected again since the page was opened. */
  reconnected?: string[]
}

const read = () => JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as Record<string, Kept>
const unreachable = () => new ApiError('Could not reach the server.', 0)

export const mockHistoryDeletionRepository: HistoryDeletionRepository = {
  async delete(workspaceId, repositoryId, name) {
    await simulateMockLoading()
    // sessionStorage 'e2e-history-delete' loses one answer: 'lost-before' or 'lost-after' the delete.
    const lost = window.sessionStorage.getItem('e2e-history-delete')
    window.sessionStorage.removeItem('e2e-history-delete')
    if (lost === 'lost-before') throw unreachable()

    const me = useAuthStore.getState().user
    const role = (await listWorkspaceMembers(workspaceId)).members.find((member) => member.userId === me?.id)?.role
    if (!isWorkspaceOwner(role)) throw new ApiError('Only the workspace owner can delete a repository’s history.', 403)

    const store = read()
    const kept = store[workspaceId] ?? {}
    if (kept.reconnected?.includes(repositoryId)) throw new ApiError('This repository is connected again, so nothing was deleted.', 409)
    const repository = kept.repositories?.find((item) => item.id === repositoryId)
    if (repository) {
      if (name !== repository.name) throw new ApiError('Type the repository name exactly to confirm.', 422)
      const reviewIds = removeMockReviews(workspaceId, repositoryId)
      store[workspaceId] = {
        ...kept,
        repositories: kept.repositories?.filter((item) => item.id !== repositoryId),
        scans: kept.scans?.filter((scan) => scan.repository_id !== repositoryId),
        deletions: [...kept.deletions ?? [], { repository_id: repositoryId, repository_name: repository.name, deleted_by_name: me?.name ?? null, deleted_at: new Date().toISOString(), review_ids: reviewIds }],
      }
      window.localStorage.setItem(storageKey, JSON.stringify(store))
    } else if (!kept.deletions?.some((item) => item.repository_id === repositoryId)) {
      throw new ApiError('Repository not found.', 404)
    }
    if (lost === 'lost-after') throw unreachable()
  },
  async find(workspaceId, target) {
    await simulateMockLoading()
    if (window.sessionStorage.getItem('e2e-history-fail')) throw unreachable()
    const found = read()[workspaceId]?.deletions?.find((item) => 'repositoryId' in target ? item.repository_id === target.repositoryId : item.review_ids.includes(target.reviewId))
    return found ?? null
  },
}
