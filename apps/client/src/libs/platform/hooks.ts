import { useCallback } from 'react'
import { mockGetPlatformGithub, mockStartPlatformGithub } from '@/libs/repositories/mock'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiBaseUrl, ApiError, HttpStatus } from '@/libs/api/client'
import { mockSetupService } from '@/libs/setup/mock'
import { setupQueryKeys } from '@/libs/setup/hooks'
import { useAuth } from '@/stores/auth-store'
import {
  acceptOwnershipOffer,
  cancelOwnerTransfer,
  cancelPlatformUpdate,
  checkPlatformUpdate,
  createOwnerTransfer,
  declineOwnershipOffer,
  getOwnershipOffer,
  getPlatformGithub,
  getPlatformMe,
  getPlatformOwner,
  getPlatformRateLimits,
  getPlatformServer,
  getPlatformUpdate,
  putPlatformRateLimits,
  resetPlatformRateLimits,
  startPlatformGithubManifest,
  startPlatformUpdate,
} from './api'
import { isLocalMockPlatform, platformService } from './index'
import type {
  AuditArea,
  PlatformFlagKey,
  NewEmailServiceInput,
  PlatformFlag,
  PlatformGithubInfo,
  PlatformGithubManifestInput,
  PlatformMeInfo,
  RateLimitValues,
  SetActiveEmailInput,
  SetMaintenanceInput,
  StartEmailTestInput,
  UpdateEmailServiceInput,
} from './types'

const ADMIN_STALE_MS = 30_000

export const platformQueryKeys = {
  all: ['platform'] as const,
  me: () => ['platform', 'me'] as const,
  update: () => ['platform', 'update'] as const,
  github: () => ['platform', 'github'] as const,
  server: () => ['platform', 'server'] as const,
  email: () => ['platform', 'email'] as const,
  limits: () => ['platform', 'limits'] as const,
  flags: () => ['platform', 'flags'] as const,
  maintenance: () => ['platform', 'maintenance'] as const,
  owner: () => ['platform', 'owner'] as const,
  audit: (area: AuditArea) => ['platform', 'audit', area] as const,
  ownershipOffer: () => ['platform', 'ownership-offer'] as const,
  publicMaintenance: () => ['maintenance'] as const,
  features: () => ['features'] as const,
  publicFeatures: () => ['features', 'public'] as const,
}

export function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === HttpStatus.Forbidden
}

const OWNER_ONLY_KEYS = [
  platformQueryKeys.update(),
  platformQueryKeys.github(),
  platformQueryKeys.server(),
  platformQueryKeys.email(),
  platformQueryKeys.limits(),
  platformQueryKeys.flags(),
  platformQueryKeys.maintenance(),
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
export function usePlatformRole(enabled = true) {
  const { user } = useAuth()
  const query = useQuery({
    queryKey: platformQueryKeys.me(),
    queryFn: () => (isLocalMockPlatform() ? mockSetupService.getMe() : getPlatformMe()),
    enabled: enabled && Boolean(user),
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
    isError: query.isError,
    refetch: query.refetch,
  }
}

export function useIsPlatformOwner() {
  const role = usePlatformRole()
  return {
    isPlatformOwner: role.isPlatformOwner,
    isLoading: role.isLoading,
    isFetched: role.isFetched,
  }
}

async function getServerDetails() {
  if (!isLocalMockPlatform()) return getPlatformServer()
  const appUrl = window.location.origin
  return { installKind: 'trial' as const, connection: null, appUrl, apiUrl: new URL(apiBaseUrl, appUrl).href }
}

export function usePlatformServer() {
  return useQuery({
    queryKey: platformQueryKeys.server(),
    queryFn: usePlatformQueryFn(getServerDetails),
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function usePlatformUpdate(enabled = true, refetchInterval?: number) {
  const queryFn = usePlatformQueryFn(getPlatformUpdate)
  return useQuery({
    queryKey: platformQueryKeys.update(),
    queryFn,
    enabled,
    refetchInterval,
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

export function useCancelPlatformUpdate() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (token?: string) => cancelPlatformUpdate(token),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('update') })
    },
    onError: onForbidden,
  })
}

export function usePlatformGithub(enabled = true) {
  const queryFn = usePlatformQueryFn(isLocalMockPlatform() ? mockGetPlatformGithub : getPlatformGithub)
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
  return Boolean(info.checkError)
}

export function useStartPlatformGithubManifest() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (input: PlatformGithubManifestInput) => (isLocalMockPlatform() ? mockStartPlatformGithub(input) : startPlatformGithubManifest(input)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.github() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('github') })
      void queryClient.invalidateQueries({ queryKey: ['github-app-status'] })
      void queryClient.invalidateQueries({ queryKey: ['repository-connections'] })
    },
    onError: onForbidden,
  })
}

export function usePlatformEmail(enabled = true) {
  const queryFn = usePlatformQueryFn(platformService.getEmailSettings)
  return useQuery({
    queryKey: platformQueryKeys.email(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function useCreateEmailService() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    gcTime: 0,
    mutationFn: (input: NewEmailServiceInput) => platformService.createEmailService(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.email() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('email') })
    },
    onError: onForbidden,
  })
}

export function useUpdateEmailService() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, input }: { id: string; input: UpdateEmailServiceInput }) =>
      platformService.updateEmailService(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.email() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('email') })
    },
    onError: onForbidden,
  })
}

export function useDeleteEmailService() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (id: string) => platformService.deleteEmailService(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.email() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('email') })
    },
    onError: onForbidden,
  })
}

export function useRefreshEmailStatus() {
  const queryClient = useQueryClient()
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: platformQueryKeys.email() })
    void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('email') })
  }, [queryClient])
}

export function useStartEmailTest() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    gcTime: 0,
    mutationFn: ({
      id,
      input,
      idempotencyKey,
    }: {
      id: string
      input: StartEmailTestInput
      idempotencyKey: string
    }) => platformService.startEmailTest(id, input, idempotencyKey),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('email') })
    },
    onError: onForbidden,
  })
}

export function useSetActiveEmail() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (input: SetActiveEmailInput) => platformService.setActiveEmail(input),
    onSuccess: (updated) => {
      queryClient.setQueryData(platformQueryKeys.email(), updated)
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('email') })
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

export function usePlatformFlags(enabled = true) {
  const queryFn = usePlatformQueryFn(platformService.getFlags)
  return useQuery({
    queryKey: platformQueryKeys.flags(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function useSetPlatformFlag() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: ({ key, enabled, note }: { key: PlatformFlagKey; enabled: boolean; note?: string | null }) =>
      platformService.setFlag(key, enabled, note),
    onMutate: async ({ key, enabled }) => {
      await queryClient.cancelQueries({ queryKey: platformQueryKeys.flags() })
      const previous = queryClient.getQueryData<PlatformFlag[]>(platformQueryKeys.flags())
      if (previous) {
        queryClient.setQueryData<PlatformFlag[]>(
          platformQueryKeys.flags(),
          previous.map((flag) => (flag.key === key ? { ...flag, enabled } : flag)),
        )
      }
      return { previous }
    },
    onError: (error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(platformQueryKeys.flags(), context.previous)
      }
      onForbidden(error)
    },
    onSuccess: (updated) => {
      if (updated.key === 'openRegistration') void queryClient.invalidateQueries({ queryKey: ['auth', 'capabilities'] })
      queryClient.setQueryData<PlatformFlag[]>(platformQueryKeys.flags(), (current) =>
        current ? current.map((flag) => (flag.key === updated.key ? updated : flag)) : current,
      )
    },
    onSettled: (_data, error) => {
      if (isForbiddenError(error)) return
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.flags() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('flags') })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.features() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.publicFeatures() })
    },
  })
}

export function usePlatformMaintenance(enabled = true) {
  const queryFn = usePlatformQueryFn(platformService.getMaintenance)
  return useQuery({
    queryKey: platformQueryKeys.maintenance(),
    queryFn,
    enabled,
    staleTime: ADMIN_STALE_MS,
    retry: false,
  })
}

export function useSetPlatformMaintenance() {
  const queryClient = useQueryClient()
  const onForbidden = useNotifyForbidden()
  return useMutation({
    mutationFn: (input: SetMaintenanceInput) => platformService.setMaintenance(input),
    onSuccess: (updated) => {
      queryClient.setQueryData(platformQueryKeys.maintenance(), updated)
      queryClient.setQueryData(
        platformQueryKeys.publicMaintenance(),
        updated.enabled
          ? { enabled: true, message: updated.message, backAt: updated.backAt }
          : { enabled: false },
      )
    },
    onError: onForbidden,
    onSettled: (_data, error) => {
      if (isForbiddenError(error)) return
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.maintenance() })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.audit('maintenance') })
      void queryClient.invalidateQueries({ queryKey: platformQueryKeys.publicMaintenance() })
    },
  })
}

/** Flags safe for before sign-in. Fails closed to false while loading and when the request fails. */
export function usePublicFeatures() {
  return useQuery({
    queryKey: platformQueryKeys.publicFeatures(),
    queryFn: () => platformService.getPublicFeatures(),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  })
}

/** The thaiLanguage kill switch: off unless the server says on. */
export function useThaiLanguage() {
  const query = usePublicFeatures()
  // A background refetch failure keeps the last successful data in the cache. Fail closed:
  // only the latest successful response with the flag on may enable Thai.
  return { enabled: query.isSuccess && query.data?.thaiLanguage === true, isFetched: query.isFetched }
}

export function usePublicMaintenance({ enabled = true, poll = false }: { enabled?: boolean; poll?: boolean } = {}) {
  return useQuery({
    queryKey: platformQueryKeys.publicMaintenance(),
    queryFn: () => platformService.getPublicMaintenance(),
    enabled,
    staleTime: poll ? 0 : 15_000,
    refetchInterval: poll ? 30_000 : false,
    retry: false,
  })
}

export function usePlatformAudit(area: AuditArea, enabled = true) {
  const onForbidden = useNotifyForbidden()
  return useInfiniteQuery({
    queryKey: platformQueryKeys.audit(area),
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam }) => {
      try {
        return await platformService.getAudit(area, 5, pageParam)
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
