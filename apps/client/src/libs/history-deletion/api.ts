import { ApiError, apiRequest, queryString } from '@/libs/api/client'
import type { HistoryDeletion, HistoryDeletionRepository } from './types'

export const apiHistoryDeletionRepository: HistoryDeletionRepository = {
  delete: async (workspaceId, repositoryId, name) => {
    await apiRequest(`/repositories/${encodeURIComponent(repositoryId)}/history/delete?${queryString({ workspace_id: workspaceId })}`, { method: 'POST', data: { name } })
  },
  find: async (workspaceId, target) => {
    const path = 'repositoryId' in target ? `/repositories/${encodeURIComponent(target.repositoryId)}` : `/scan-reviews/${encodeURIComponent(target.reviewId)}`
    try {
      return await apiRequest<HistoryDeletion>(`${path}/history-deletion?${queryString({ workspace_id: workspaceId })}`)
    } catch (error) {
      // Not deleted. An address that was never an id answers 422.
      if (error instanceof ApiError && (error.status === 404 || error.status === 422)) return null
      throw error
    }
  },
}
