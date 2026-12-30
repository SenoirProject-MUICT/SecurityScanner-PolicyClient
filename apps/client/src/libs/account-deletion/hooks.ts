import { useQuery } from '@tanstack/react-query'
import { acceptAccountDeletion, confirmAccountDeletion, getAccountDeletionPreview, getAccountDeletionStatus } from './index'
import { accountDeletionPollInterval } from './polling'

export const accountDeletionQueryKeys = {
  preview: (userId: string) => ['account-deletion', 'preview', userId] as const,
  status: (statusToken: string) => ['account-deletion', 'status', statusToken] as const,
}

export function useAccountDeletionPreview(userId: string, enabled: boolean) {
  return useQuery({
    queryKey: accountDeletionQueryKeys.preview(userId),
    queryFn: getAccountDeletionPreview,
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  })
}

export function useAccountDeletionStatus(statusToken: string | null) {
  return useQuery({
    queryKey: accountDeletionQueryKeys.status(statusToken ?? ''),
    queryFn: () => getAccountDeletionStatus(statusToken!),
    enabled: Boolean(statusToken),
    retry: false,
    refetchOnWindowFocus: false,
    // Keep checking while cleanup is still under way; a confirmed result or lost receipt stops it.
    refetchInterval: (query) => accountDeletionPollInterval(query.state.data, query.state.error),
  })
}

export { acceptAccountDeletion, confirmAccountDeletion, getAccountDeletionPreview, getAccountDeletionStatus }
