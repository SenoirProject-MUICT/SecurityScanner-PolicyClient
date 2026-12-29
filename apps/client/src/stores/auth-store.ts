import { create } from 'zustand'
import { useMaintenanceStore } from './maintenance-store'
import { queryClient } from '@/libs/api/query-client'
import { authQueryKeys } from '@/libs/auth/query-keys'
import { authService, type AuthUser } from '@/libs/auth'
import { clearRecentSearches } from '@/libs/search/recent'
import { clearPendingInviteToken, consumePreservedPendingInviteToken } from '@/libs/workspaces/email-invites'

type AuthState = {
  user: AuthUser | null
  isLoading: boolean
  unavailable: boolean
  initialize: () => Promise<void>
}

let initialization: Promise<void> | null = null

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isLoading: true,
  unavailable: false,
  initialize: () => {
    if (!initialization) {
      initialization = (async () => {
        let receivedAuthUpdate = false
        authService.subscribe((user, unavailable = false) => {
          receivedAuthUpdate = true
          const previousUser = useAuthStore.getState().user
          if (!user || (previousUser && previousUser.id !== user.id)) clearRecentSearches()
          if (previousUser && previousUser.id !== user?.id) {
            queryClient.clear()
            if (!consumePreservedPendingInviteToken()) clearPendingInviteToken()
          }
          set({ user, unavailable })
        })
        try {
          const user = await queryClient.query({
            queryKey: authQueryKeys.current(),
            queryFn: () => authService.getCurrentUser(),
            staleTime: 0,
            retry: false,
            networkMode: 'always',
          })
          if (!receivedAuthUpdate) set({ user })
        } catch {
          if (!receivedAuthUpdate) {
            set({ user: null, unavailable: authService.hasStoredSession() && !useMaintenanceStore.getState().active })
          }
        } finally { set({ isLoading: false }) }
      })()
    }
    return initialization
  },
}))

export function initializeAuthStore() {
  return useAuthStore.getState().initialize()
}

export function useAuth() {
  return useAuthStore()
}
