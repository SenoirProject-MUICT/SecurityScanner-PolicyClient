import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { twoStepService } from './index'
import type { CreateRecoveryInput, RecoveryRequestState } from './types'

export const twoStepQueryKeys = {
  all: ['mfa'] as const,
  status: (userId?: string | null) => ['mfa', 'status', userId ?? 'anon'] as const,
  recoveryList: (state?: RecoveryRequestState | null) => ['platform', 'account-recovery', state ?? 'all'] as const,
}

export function useMfaStatus(enabled = true) {
  const { user } = useAuth()
  return useQuery({
    queryKey: twoStepQueryKeys.status(user?.id),
    queryFn: () => twoStepService.getStatus(),
    enabled: enabled && Boolean(user),
    staleTime: 15_000,
    retry: false,
  })
}

export function useRecoveryRequests(state?: RecoveryRequestState | null, enabled = true) {
  return useQuery({
    queryKey: twoStepQueryKeys.recoveryList(state),
    queryFn: () => twoStepService.listRecoveryRequests(state),
    enabled,
    staleTime: 10_000,
    retry: false,
  })
}

export function useSetWorkspaceMfa(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (required: boolean) => twoStepService.setWorkspaceMfaRequirement(workspaceId, required),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: twoStepQueryKeys.all })
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
    },
  })
}

export function useCancelOwnRecovery() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { caseId: string; revision?: number; reason?: string }) => twoStepService.cancelOwnRecovery(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: twoStepQueryKeys.all })
    },
  })
}

export function useCreateRecoveryRequest() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateRecoveryInput) => twoStepService.createRecoveryRequest(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['platform', 'account-recovery'] })
      void queryClient.invalidateQueries({ queryKey: ['platform', 'audit', 'accounts'] })
    },
  })
}

export function useCancelRecoveryRequestAsOwner() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ requestId, reason, revision }: { requestId: string; reason?: string; revision?: number }) =>
      twoStepService.cancelRecoveryRequestAsOwner(requestId, { reason, revision }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['platform', 'account-recovery'] })
      void queryClient.invalidateQueries({ queryKey: ['platform', 'audit', 'accounts'] })
    },
  })
}
