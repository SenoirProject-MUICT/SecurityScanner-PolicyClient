import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { apiWorkspaceSettingsRepository } from './api'
import { mockWorkspaceSettingsRepository } from './mock'
import { workspaceSettingsQueryKeys } from './query-keys'

const repository = useRuntimeModeStore.getState().isProd ? apiWorkspaceSettingsRepository : mockWorkspaceSettingsRepository

export function useWorkspaceSettings() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: workspaceSettingsQueryKeys.detail(workspaceId),
    queryFn: () => repository.get(workspaceId),
    enabled: Boolean(workspaceId),
    // Another admin can change this at any time, so don't trust a cached value for long.
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
  const mutation = useMutation({
    mutationKey: workspaceSettingsQueryKeys.setPolicyReview(workspaceId),
    mutationFn: (enabled: boolean) => repository.setPolicyReview(workspaceId, enabled),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceSettingsQueryKeys.detail(workspaceId) }),
      queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
      queryClient.invalidateQueries({ queryKey: policyQueryKeys.allHistory(workspaceId) }),
    ]),
  })
  return {
    settings: query.data,
    /** Undefined until loaded, so callers don't flash the wrong workflow. */
    reviewEnabled: query.data?.policyReviewEnabled,
    error: query.error instanceof Error ? query.error.message : '',
    refetch: query.refetch,
    isFetching: query.isFetching,
    setPolicyReview: mutation.mutateAsync,
    isSaving: mutation.isPending,
  }
}
