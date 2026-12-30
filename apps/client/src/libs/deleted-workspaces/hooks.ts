import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { listDeletedWorkspaces, restoreWorkspace } from './index'
import type { RestoreWorkspaceInput } from './types'

export const deletedWorkspaceQueryKeys = {
  all: (userId: string) => ['deleted-workspaces', userId] as const,
}

export function useDeletedWorkspaces(enabled = true) {
  const { user } = useAuth()
  const query = useQuery({
    queryKey: deletedWorkspaceQueryKeys.all(user?.id ?? ''),
    queryFn: () => listDeletedWorkspaces(),
    enabled: Boolean(user) && enabled,
    retry: false,
    refetchOnWindowFocus: false,
  })
  return { ...query, items: query.data?.items ?? [] }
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
