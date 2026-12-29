import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { setupService, type PlatformGithubInput } from './index'
import { writeFinishFlag } from './finish-flag'
import { apiRequest, HttpMethod } from '@/libs/api/client'
import { ApiRoute } from '@/libs/api/routes'
import { notifyApiAuthChange, saveApiSession, type ApiSession } from '@/libs/auth/session'
import type { AuthUser } from '@/libs/auth'

export function useCreateSetupOwner() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: { code: string; email: string; password: string; name: string }) => {
      const result = await apiRequest<{ user: AuthUser; session: ApiSession }>(
        ApiRoute.setup.ownerAccount, { method: HttpMethod.Post, data: input }, false,
      )
      writeFinishFlag({ userId: result.user.id, step: 'registration' })
      saveApiSession(result.session)
      notifyApiAuthChange(result.user)
      queryClient.setQueryData(setupQueryKeys.state(), 'done')
    },
  })
}

export const setupQueryKeys = {
  state: () => ['setup', 'state'] as const,
  me: () => ['setup', 'platform-me'] as const,
  github: () => ['setup', 'github-status'] as const,
}

/** Whether first-run setup is open. Asked once per page load: a failure is retried once, then the app stays closed. */
export function useSetupState() {
  return useQuery({ queryKey: setupQueryKeys.state(), queryFn: () => setupService.getState(), staleTime: Infinity, gcTime: Infinity, retry: 1, retryDelay: 400, refetchOnWindowFocus: false, refetchOnReconnect: false })
}

export function useVerifySetupCode() {
  return useMutation({ mutationFn: (code: string) => setupService.verifyCode(code) })
}

export function useClaimPlatformOwner() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ code }: { code: string; userId: string }) => setupService.claim(code),
    onSuccess: (_result, { userId }) => {
      // The flag first, so the gate that sees "done" already knows this tab is still finishing.
      writeFinishFlag({ userId, step: 'registration' })
      queryClient.setQueryData(setupQueryKeys.state(), 'done')
    },
  })
}

export function usePlatformMe(enabled: boolean) {
  return useQuery({ queryKey: setupQueryKeys.me(), queryFn: () => setupService.getMe(), enabled, retry: false, staleTime: 0 })
}

export function useGithubSetupStatus() {
  return useQuery({ queryKey: setupQueryKeys.github(), queryFn: () => setupService.getGithubStatus(), retry: false, staleTime: 0, gcTime: 0 })
}

export function useStartPlatformGithub() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: PlatformGithubInput) => setupService.startGithub(input),
    onSuccess: (result) => { if (result.kind !== 'form') void queryClient.invalidateQueries({ queryKey: setupQueryKeys.github() }) },
  })
}
