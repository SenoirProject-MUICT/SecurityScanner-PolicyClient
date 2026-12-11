import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { isWorkspaceAccessLostError } from '@/libs/workspaces/errors'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { useWorkspaceStore } from '@/stores/workspace-store'

const staleTime: number = 30_000
const gcTime: number = 5 * 60_000

function handleWorkspaceAccessError(error: unknown) {
  if (!isWorkspaceAccessLostError(error)) return
  const { enteredWorkspaceId, setAccessNotice } = useWorkspaceStore.getState()
  if (!enteredWorkspaceId) return
  setAccessNotice('Your access to that workspace has ended, or the workspace is no longer available.')
  void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all() })
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: handleWorkspaceAccessError }),
  mutationCache: new MutationCache({ onError: handleWorkspaceAccessError }),
  defaultOptions: {
    queries: {
      staleTime,
      gcTime,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => !isWorkspaceAccessLostError(error) && !(error instanceof Error && /sign in|session is invalid/i.test(error.message)) && failureCount < 2,
    },
    mutations: { retry: 0, networkMode: 'always' },
  },
})


