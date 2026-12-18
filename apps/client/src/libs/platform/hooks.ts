import { useCallback } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { setupQueryKeys } from '@/libs/setup/hooks'
import { useAuth } from '@/stores/auth-store'
import {
  acceptOwnershipOffer,
  cancelOwnerTransfer,
  checkPlatformUpdate,
  createOwnerTransfer,
  declineOwnershipOffer,
  getOwnershipOffer,
  getPlatformAudit,
  getPlatformGithub,
  getPlatformMe,
  getPlatformOwner,
  getPlatformRateLimits,
  getPlatformUpdate,
  putPlatformRateLimits,
  resetPlatformRateLimits,
  startPlatformGithubManifest,
  startPlatformUpdate,
} from './api'
import type { AuditArea, PlatformGithubInfo, PlatformGithubManifestInput, PlatformMeInfo, RateLimitValues } from './types'

const ADMIN_STALE_MS = 30_000

export const platformQueryKeys = {
  all: ['platform'] as const,
  me: () => ['platform', 'me'] as const,
  update: () => ['platform', 'update'] as const,
  github: () => ['platform', 'github'] as const,
  limits: () => ['platform', 'limits'] as const,
  owner: () => ['platform', 'owner'] as const,
  audit: (area: AuditArea) => ['platform', 'audit', area] as const,
  ownershipOffer: () => ['platform', 'ownership-offer'] as const,
}

export function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === HttpStatus.Forbidden
}

const OWNER_ONLY_KEYS = [
  platformQueryKeys.update(),
  platformQueryKeys.github(),
  platformQueryKeys.limits(),
  platformQueryKeys.owner(),
  ['platform', 'audit'] as const,
] as const

/** Immediately drops owner role/cache and confirms with the server when any /platform/* call returns 403. */
function useNotifyForbidden() {
  const queryClient = useQueryClient()
  return useCallback((error: unknown) => {
    if (!isForbiddenError(error)) return
    queryClient.setQueryData<PlatformMeInfo>(platformQueryKeys.me(), (current) => ({
      isPlatformOwner: false,
      setupCompleted: current?.setupCompleted ?? true,
    }))
    queryClient.setQueryData<PlatformMeInfo>(setupQueryKeys.me(), (current) => ({
      isPlatformOwner: false,
      setupCompleted: current?.setupCompleted ?? true,
    }))
    for (const queryKey of OWNER_ONLY_KEYS) {
      queryClient.removeQueries({ queryKey })
    }
    void queryClient.invalidateQueries({ queryKey: platformQueryKeys.me() })
    void queryClient.invalidateQueries({ queryKey: setupQueryKeys.me() })
  }, [queryClient])
}

function usePlatformQueryFn<T>(fn: () => Promise<T>) {
  const onForbidden = useNotifyForbidden()
  return useCallback(async () => {
    try {
      return await fn()
    } catch (error) {
      onForbidden(error)
      throw error
    }
  }, [fn, onForbidden])
}

/** Whether the signed-in user is the platform owner. Failures resolve to false so regular views never break. */
export function usePlatformRole() {
  const { user } = useAuth()
  const query = useQuery({
    queryKey: platformQueryKeys.me(),
    queryFn: getPlatformMe,
    enabled: Boolean(user),
    staleTime: ADMIN_STALE_MS,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  })
  return {
    data: query.data,
    isPlatformOwner: query.data?.isPlatformOwner === true,
    isLoading: query.isLoading,
    isFetched: query.isFetched,
    refetch: query.refetch,
  }
}

export function usePlatformUpdate(enabled = true) {
  const queryFn = usePlatformQueryFn(getPlatformUpdate)
  return useQuery({
    queryKey: platformQueryKeys.update(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function useCheckPlatformUpdate() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: checkPlatformUpdate,
    onSuccess: (data) => {
      queryClient.setQueryData(platformQueryKeys.update(), data)
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('update') })
    },
    onError: onForbidden,
  })
}

export function useStartPlatformUpdate() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (version: string) => startPlatformUpdate(version),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('update') })
    },
    onError: onForbidden,
  })
}

export function usePlatformGithub(enabled = true) {
  const queryFn = usePlatformQueryFn(getPlatformGithub)
  return useQuery({
    queryKey: platformQueryKeys.github(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function hasGithubProblem(info: PlatformGithubInfo | undefined): boolean {
  if (!info || !info.connected) return false
  return info.installation === 'suspended'
    || info.installation === 'uninstalled'
    || (info.sync?.failing ?? 0) > 0
    || Boolean(info.checkError)
}

export function useStartPlatformGithubManifest() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (input: PlatformGithubManifestInput) => startPlatformGithubManifest(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.github() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('github') })
    },
    onError: onForbidden,
  })
}

export function usePlatformRateLimits(enabled = true) {
  const queryFn = usePlatformQueryFn(getPlatformRateLimits)
  return useQuery({
    queryKey: platformQueryKeys.limits(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function useSavePlatformRateLimits() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (input: { values: Partial<RateLimitValues>; version: number; note?: string | null }) =>
      putPlatformRateLimits(input),
    onSuccess: (data) => {
      queryClient.setQueryData(platformQueryKeys.limits(), data)
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('limits') })
    },
    onError: onForbidden,
  })
}

export function useResetPlatformRateLimits() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: resetPlatformRateLimits,
    onSuccess: (data) => {
      queryClient.setQueryData(platformQueryKeys.limits(), data)
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('limits') })
    },
    onError: onForbidden,
  })
}

export function usePlatformAudit(area: AuditArea, enabled = true) {
  const onForbidden = useNotifyForbidden()
  return useInfiniteQuery({
    queryKey: platformQueryKeys.audit(area),
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam }) => {
      try {
        return await getPlatformAudit(area, 5, pageParam)
      } catch (error) {
        onForbidden(error)
        throw error
      }
    },
    getNextPageParam: (lastPage) => lastPage.nextBefore ?? undefined,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function usePlatformOwner(enabled = true) {
  const queryFn = usePlatformQueryFn(getPlatformOwner)
  return useQuery({
    queryKey: platformQueryKeys.owner(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function useCreateOwnerTransfer() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    gcTime: 0,
    mutationFn: ({ email, readPassword }: { email: string; readPassword: () => string }) =>
      createOwnerTransfer({ email, password: readPassword() }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.owner() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('owner') })
    },
    onError: onForbidden,
  })
}

export function useCancelOwnerTransfer() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (transferId: string) => cancelOwnerTransfer(transferId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.owner() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('owner') })
    },
    onError: onForbidden,
  })
}

export function useOwnershipOffer() {
  const { user } = useAuth()
  return useQuery({
    queryKey: platformQueryKeys.ownershipOffer(),
    queryFn: getOwnershipOffer,
    enabled: Boolean(user),
    staleTime: ADMIN_STALE_MS,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  })
}

export function useAcceptOwnershipOffer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (transferId: string) => acceptOwnershipOffer(transferId),
    onSuccess: () => {
      queryClient.setQueryData<PlatformMeInfo>(platformQueryKeys.me(), { isPlatformOwner: true, setupCompleted: true })
      queryClient.setQueryData<PlatformMeInfo>(setupQueryKeys.me(), { isPlatformOwner: true, setupCompleted: true })
      queryClient.setQueryData(platformQueryKeys.ownershipOffer(), null)
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.all })
    },
  })
}

export function useDeclineOwnershipOffer() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (transferId: string) => declineOwnershipOffer(transferId),
    onSuccess: () => {
      queryClient.setQueryData(platformQueryKeys.ownershipOffer(), null)
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.ownershipOffer() })
    },
  })
}
