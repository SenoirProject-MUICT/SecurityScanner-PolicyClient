import { useQuery } from '@tanstack/react-query'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useIsWorkspaceAdmin } from '@/libs/workspaces/hooks'
import { getUpdateInfo } from './api'

/** Update information for workspace admins. Other members and mock mode never ask. */
export function useUpdateInfo() {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { isAdmin } = useIsWorkspaceAdmin()
  const query = useQuery({
    queryKey: ['updates', workspaceId],
    queryFn: () => getUpdateInfo(workspaceId),
    enabled: isProd && isAdmin && Boolean(workspaceId),
    staleTime: 10 * 60_000,
    retry: false,
  })
  return { info: query.data, workspaceId, isAdmin }
}
