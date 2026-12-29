import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { authMutationKeys, authQueryKeys } from './query-keys'
import { authService, type AuthUser } from './index'
import type { AvatarUploadOptions, RegistrationOptions } from './types'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { clearPendingInviteToken, preservePendingInviteTokenOnce } from '@/libs/workspaces/email-invites'

export function useAuthCapabilities(enabled = true) {
  return useQuery({
    queryKey: authQueryKeys.capabilities(),
    queryFn: () => authService.getCapabilities(),
    enabled,
    staleTime: 30_000,
    retry: false,
  })
}

export function useAuthMutations() {
  const queryClient = useQueryClient()
  const applyUser = (user: AuthUser) => {
    const current = useAuthStore.getState().user
    if (!current || current.id !== user.id) return
    useAuthStore.setState({ user })
    void queryClient.invalidateQueries({ queryKey: authQueryKeys.current() })
  }
  const signIn = useMutation({ mutationKey: authMutationKeys.signIn(), mutationFn: ({ email, password }: { email: string; password: string }) => authService.signIn(email, password) })
  const signUp = useMutation({ mutationKey: authMutationKeys.signUp(), mutationFn: ({ email, password, name, registration }: { email: string; password: string; name: string; registration?: RegistrationOptions }) => authService.signUp(email, password, name, registration) })
  const updateProfile = useMutation({ mutationKey: authMutationKeys.updateProfile(), mutationFn: authService.updateProfile, onSuccess: applyUser })
  const uploadAvatar = useMutation({ mutationKey: authMutationKeys.uploadAvatar(), mutationFn: ({ file, options }: { file: File; options?: AvatarUploadOptions }) => authService.uploadAvatar(file, options), onSuccess: applyUser })
  const deleteAvatar = useMutation({ mutationKey: authMutationKeys.deleteAvatar(), mutationFn: () => authService.deleteAvatar(), onSuccess: applyUser })
  const changePassword = useMutation({
    mutationKey: authMutationKeys.changePassword(),
    mutationFn: ({ currentPassword, newPassword }: { currentPassword: string; newPassword: string }) => authService.changePassword(currentPassword, newPassword),
    // The server signs other devices out with the change, so the list on screen is out of date.
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['auth', 'devices'] }) },
  })
  const signOut = useMutation<void, Error, { keepInviteToken?: boolean } | undefined>({
    mutationKey: authMutationKeys.signOut(),
    mutationFn: (options) => {
      if (options?.keepInviteToken) preservePendingInviteTokenOnce()
      return authService.signOut()
    },
    onSuccess: (_, options) => {
      if (!options?.keepInviteToken) clearPendingInviteToken()
      useAuthStore.setState({ user: null })
      useWorkspaceStore.getState().resetSelection()
      queryClient.clear()
    },
  })
  return {
    signIn: (email: string, password: string) => signIn.mutateAsync({ email, password }),
    signUp: (email: string, password: string, name: string, registration?: RegistrationOptions) => signUp.mutateAsync({ email, password, name, registration }),
    updateProfile: updateProfile.mutateAsync,
    uploadAvatar: (file: File, options?: AvatarUploadOptions) => uploadAvatar.mutateAsync({ file, options }),
    deleteAvatar: () => deleteAvatar.mutateAsync(),
    changePassword: (currentPassword: string, newPassword: string) => changePassword.mutateAsync({ currentPassword, newPassword }),
    signOut: signOut.mutateAsync,
    isPending: signIn.isPending || signUp.isPending || updateProfile.isPending || uploadAvatar.isPending || deleteAvatar.isPending || changePassword.isPending || signOut.isPending,
  }
}
