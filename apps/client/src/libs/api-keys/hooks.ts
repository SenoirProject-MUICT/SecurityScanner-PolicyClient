import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { apiKeyQueryKeys } from './query-keys'
import { createApiKey, listApiKeys, revokeApiKey, type CreateApiKeyInput, type CreatedApiKey } from './index'

export function isApiKeyForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === HttpStatus.Forbidden
}

export function useApiKeys(workspaceId: string, options: { enabled: boolean }) {
  const queryClient = useQueryClient()
  const enabled = Boolean(workspaceId && options.enabled)
  const query = useQuery({
    queryKey: apiKeyQueryKeys.list(workspaceId),
    queryFn: () => listApiKeys(workspaceId),
    enabled,
    refetchOnWindowFocus: 'always',
    retry: (failureCount, error) => !isApiKeyForbidden(error) && failureCount < 1,
  })

  const accessDenied = isApiKeyForbidden(query.error)

  useEffect(() => {
    if (accessDenied && workspaceId) {
      queryClient.removeQueries({ queryKey: apiKeyQueryKeys.list(workspaceId) })
    }
  }, [accessDenied, workspaceId, queryClient])

  const keys = accessDenied || !enabled ? [] : (query.data ?? [])
  const hasLoaded = !accessDenied && enabled && query.data !== undefined

  return {
    keys,
    hasLoaded,
    dataUpdatedAt: query.dataUpdatedAt,
    isLoading: enabled && query.isPending && !accessDenied,
    isFetching: enabled && query.isFetching,
    error: query.error instanceof Error ? query.error.message : '',
    rawError: query.error,
    accessDenied,
    refetch: query.refetch,
  }
}

/**
 * Runs create OUTSIDE React Query's MutationCache so the plaintext `key` returned
 * by the API is never retained inside any shared cache.
 */
export function useCreateApiKeyRequest(workspaceId: string) {
  const queryClient = useQueryClient()
  return async (input: CreateApiKeyInput): Promise<CreatedApiKey> => {
    const created = await createApiKey(workspaceId, input)
    void queryClient.invalidateQueries({ queryKey: apiKeyQueryKeys.list(workspaceId) })
    return created
  }
}

export function useRevokeApiKey(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (keyId: string) => revokeApiKey(workspaceId, keyId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: apiKeyQueryKeys.list(workspaceId) }),
  })
}
