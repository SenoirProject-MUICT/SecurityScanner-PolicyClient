import { useQuery } from '@tanstack/react-query'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { getUpdateInfo, getVersionHistory } from './api'

// The API asks GitHub at most once an hour, so this only needs to be often enough to notice.
const RECHECK_MS = 3 * 60 * 60_000

/** Update information for the people who may start one. Other members and mock mode never ask. */
export function useUpdateInfo() {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { canManageAppUpdates, isLoading } = useWorkspacePermissions()
  const query = useQuery({
    queryKey: ['updates', workspaceId],
    queryFn: () => getUpdateInfo(workspaceId),
    enabled: isProd && canManageAppUpdates && Boolean(workspaceId),
    staleTime: 10 * 60_000,
    refetchInterval: RECHECK_MS,
    retry: false,
  })
  return { info: query.data, workspaceId, canManageUpdates: canManageAppUpdates && !isLoading, refetch: query.refetch, isFetching: query.isFetching }
}

export function useVersionHistory(enabled: boolean) {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: ['updates', workspaceId, 'history'],
    queryFn: () => getVersionHistory(workspaceId),
    enabled: enabled && isProd && Boolean(workspaceId),
    staleTime: 10 * 60_000,
    retry: false,
  })
  return { history: query.data, isLoading: query.isLoading, isError: query.isError }
}
