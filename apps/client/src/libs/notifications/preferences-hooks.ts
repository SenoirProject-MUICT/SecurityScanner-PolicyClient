import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { useAuth } from '@/stores/auth-store'
import { notificationRepository } from './index'
import type { NotificationPreferences, PreferencesInput, RuleInput, WorkspaceRules } from './types'

// Cached answers belong to one person (and one workspace), so a second sign-in never sees the first one's.
const preferencesKey = (userId: string | undefined) => ['notifications', 'preferences', userId] as const
const rulesKey = (userId: string | undefined, workspaceId: string) => ['notifications', 'rules', userId, workspaceId] as const

export const isForbidden = (error: unknown) => error instanceof ApiError && error.status === 403

export function useNotificationPreferences() {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const key = preferencesKey(user?.id)
  const query = useQuery({ queryKey: key, queryFn: () => notificationRepository.getPreferences(), enabled: Boolean(user), retry: false, staleTime: 0 })
  // The server's confirmed answer replaces the cache; the draft lives in the screen.
  const save = useMutation({
    mutationFn: (input: PreferencesInput) => notificationRepository.putPreferences(input),
    onSuccess: (confirmed: NotificationPreferences) => queryClient.setQueryData(key, confirmed),
  })
  return { query, save }
}

export function useWorkspaceNotificationRules(workspaceId: string) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const key = rulesKey(user?.id, workspaceId)
  const query = useQuery({ queryKey: key, queryFn: () => notificationRepository.getRules(workspaceId), enabled: Boolean(user), retry: false, staleTime: 0 })
  const save = useMutation({
    mutationFn: (rules: RuleInput[]) => notificationRepository.putRules(workspaceId, rules),
    onSuccess: (confirmed: WorkspaceRules) => queryClient.setQueryData(key, confirmed),
    // Losing edit authority discards the old answer and asks again, so the screen shows what is true now.
    onError: (error) => { if (isForbidden(error)) void queryClient.invalidateQueries({ queryKey: key }) },
  })
  return { query, save }
}
