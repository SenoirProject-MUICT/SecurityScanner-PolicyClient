import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { listDeletedWorkspaces, restoreWorkspace } from './index'
import { deletedWorkspaceQueryKeys } from './query-keys'
import type { RestoreWorkspaceInput } from './types'

export { deletedWorkspaceQueryKeys } from './query-keys'

export function useDeletedWorkspaces(enabled = true) {
  const { user } = useAuth()
  const query = useInfiniteQuery({
    queryKey: deletedWorkspaceQueryKeys.all(user?.id ?? ''),
    queryFn: ({ pageParam }) => listDeletedWorkspaces({ cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: Boolean(user) && enabled,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
  return { ...query, items }
}

export function useRestoreWorkspace() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  return useMutation({
    mutationKey: ['deleted-workspaces', 'restore'],
    mutationFn: ({ workspaceId, input }: { workspaceId: string; input?: RestoreWorkspaceInput }) => restoreWorkspace(workspaceId, input),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: deletedWorkspaceQueryKeys.all(user?.id ?? '') }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.list(user?.id ?? '') }),
        queryClient.invalidateQueries({ queryKey: ['account-deletion'] }),
      ])
    },
  })
}
