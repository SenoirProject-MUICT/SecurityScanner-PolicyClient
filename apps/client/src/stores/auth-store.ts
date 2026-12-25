import { create } from 'zustand'
import { queryClient } from '@/libs/api/query-client'
import { authQueryKeys } from '@/libs/auth/query-keys'
import { authService, type AuthUser } from '@/libs/auth'
import { useWorkspaceStore } from '@/stores/workspace-store'

type AuthState = {
  user: AuthUser | null
  isLoading: boolean
  initialize: () => Promise<void>
}

let initialization: Promise<void> | null = null

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isLoading: true,
  initialize: () => {
    if (!initialization) {
      initialization = (async () => {
        authService.subscribe((user) => {
          const previousUser = useAuthStore.getState().user
          if (previousUser && previousUser.id !== user?.id) {
            queryClient.clear()
            // However the session ended, forget its workspace before React sees the change: an emptied list
            // under an entered workspace reads as lost access, and the notice would reach the next session.
            useWorkspaceStore.getState().resetSelection()
            useWorkspaceStore.getState().setAccessNotice(null)
          }
          set({ user })
        })
        try { set({ user: await queryClient.query({ queryKey: authQueryKeys.current(), queryFn: () => authService.getCurrentUser(), staleTime: 0 }) }) }
        catch { set({ user: null }) }
        finally { set({ isLoading: false }) }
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
