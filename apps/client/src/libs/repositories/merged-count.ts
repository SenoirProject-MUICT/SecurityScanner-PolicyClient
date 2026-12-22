import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiRequest, queryString } from '@/libs/api/client'
import { ApiRoute } from '@/libs/api/routes'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { mockRepositoryIntegration } from './mock'
import { repositoryQueryKeys } from './query-keys'

/** Merged pull requests of the linked repositories, counted as the Merged tab lists them. */
async function mockCount(workspaceId: string) {
  await simulateMockLoading('merged-count')
  failMockRequest('merged-count')
  const [connections, merged] = await Promise.all([mockRepositoryIntegration.listConnections(workspaceId), mockRepositoryIntegration.listReviewRequests(workspaceId, { repositoryId: null, state: 'merged' })])
  const linked = new Set(connections.flatMap((connection) => connection.repositories).filter((repository) => repository.isLinked).map((repository) => repository.id))
  return { merged: merged.filter((request) => linked.has(request.repositoryId)).length }
}

const apiCount = (workspaceId: string) => apiRequest<{ merged: number }>(`${ApiRoute.reviewRequests.collection}/counts?${queryString({ workspace_id: workspaceId })}`)

const count = useRuntimeModeStore.getState().isProd ? apiCount : mockCount

/** Null until the server has answered, so a tab never shows a 0 it has not been told. `syncKey` changes when an import moves the numbers. */
export function useMergedCount(syncKey: string, enabled: boolean) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  // Under the pull request keys, so merging or closing one reads the count again.
  const { data, refetch } = useQuery({ queryKey: [...repositoryQueryKeys.allReviewRequests(workspaceId), 'merged-count'], queryFn: () => count(workspaceId), enabled: enabled && Boolean(workspaceId) })
  useEffect(() => { if (enabled) void refetch() }, [syncKey, enabled, refetch])
  return data?.merged ?? null
}
