import { useQuery } from '@tanstack/react-query'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { usePlatformRole, usePlatformUpdate } from '@/libs/platform/hooks'
import { getVersionHistory } from './api'

// The API asks GitHub at most once an hour, so this only needs to be often enough to notice.
const RECHECK_MS = 3 * 60 * 60_000

/** The shell and Administration use the same owner-only update query. */
export function useUpdateInfo() {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const { isPlatformOwner } = usePlatformRole()
  const query = usePlatformUpdate(isProd && isPlatformOwner, RECHECK_MS)
  return { info: isProd && isPlatformOwner ? query.data : undefined, canManageUpdates: isPlatformOwner }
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
