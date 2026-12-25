import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { apiHistoryRepository } from '@/libs/disconnected-history/api'
import { historyKeys } from '@/libs/disconnected-history/hooks'
import { mockHistoryRepository } from '@/libs/disconnected-history/mock'
import type { DisconnectedRepository } from '@/libs/disconnected-history/types'
import { scanReviewKeys } from '@/libs/scan-reviews/hooks'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { apiHistoryDeletionRepository } from './api'
import { mockHistoryDeletionRepository } from './mock'
import type { DeletionTarget } from './types'

const isProd = useRuntimeModeStore.getState().isProd
const repository = isProd ? apiHistoryDeletionRepository : mockHistoryDeletionRepository
const history = isProd ? apiHistoryRepository : mockHistoryRepository

/** Asked only about an address that answers to nothing: was its history deleted? */
export function useHistoryDeletion(target: DeletionTarget | null) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const id = target ? 'repositoryId' in target ? target.repositoryId : target.reviewId : ''
  const enabled = Boolean(workspaceId && id)
  const query = useQuery({
    queryKey: [...historyKeys.all(workspaceId), 'deletion', target && 'reviewId' in target ? 'review' : 'repository', id],
    queryFn: () => repository.find(workspaceId, target!),
    enabled,
    retry: 1,
  })
  return { deletion: query.data ?? null, isLoading: enabled && query.isPending }
}

/** 'kept': the answer was lost and the history is still there. 'unknown': that couldn't be read either. */
export type DeleteOutcome = 'deleted' | 'reconnected' | 'kept' | 'unknown' | { refused: string }

export function useDeleteHistory(repositoryId: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const queryClient = useQueryClient()

  async function remove(name: string): Promise<DeleteOutcome> {
    try {
      await repository.delete(workspaceId, repositoryId, name)
      return 'deleted'
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0
      if (status === 409) return 'reconnected'
      if (status >= 400 && status < 500 && status !== 408) return { refused: (error as Error).message }
    }
    // The answer was lost, so read what happened before anyone tries again. Outside the cache: a
    // list without this repository would take the page, and the dialog on it, away.
    try {
      if (await repository.find(workspaceId, { repositoryId })) return 'deleted'
      return (await history.disconnectedRepositories(workspaceId)).some((item) => item.id === repositoryId) ? 'kept' : 'reconnected'
    } catch {
      return 'unknown'
    }
  }

  /** Reads again everything that showed this repository. */
  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['repository-connections', workspaceId] })
    void queryClient.invalidateQueries({ queryKey: historyKeys.all(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: scanReviewKeys.all(workspaceId) })
  }

  function forget() {
    queryClient.setQueryData<DisconnectedRepository[]>(historyKeys.repositories(workspaceId), (rows) => rows?.filter((row) => row.id !== repositoryId))
    refresh()
  }

  return { remove, refresh, forget }
}
