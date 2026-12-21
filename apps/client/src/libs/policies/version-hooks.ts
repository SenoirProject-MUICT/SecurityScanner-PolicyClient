import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { policyQueryKeys } from './query-keys'
import { getPolicyVersion, listPolicyVersions } from './index'

/** Stored snapshots for one policy (newest first), fetched only while `enabled` is true. */
export function usePolicyVersions(policyId: string | undefined, options: { enabled?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enabled = Boolean(workspaceId && policyId) && (options.enabled ?? true)
  const query = useQuery({
    queryKey: policyQueryKeys.versions(workspaceId, policyId ?? ''),
    queryFn: () => listPolicyVersions(policyId!, workspaceId),
    enabled,
    // A compare opens on the latest history, so it always refreshes when reopened.
    staleTime: 0,
  })
  return {
    versions: query.data ?? [],
    isLoading: enabled && query.isPending,
    error: query.error instanceof Error ? query.error.message : '',
    errorStatus: query.error instanceof ApiError ? query.error.status : null,
    refetch: query.refetch,
  }
}

/** One stored version's text and metadata, for a view that already knows which version it needs. */
export function usePolicyVersion(policyId: string | undefined, version: number | undefined, options: { enabled?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enabled = Boolean(workspaceId && policyId && version) && (options.enabled ?? true)
  const query = useQuery({
    queryKey: policyQueryKeys.version(workspaceId, policyId ?? '', version ?? 0),
    queryFn: () => getPolicyVersion(policyId!, version!, workspaceId),
    enabled,
  })
  return {
    version: query.data,
    isLoading: enabled && query.isPending,
    error: query.error instanceof Error ? query.error.message : '',
    errorStatus: query.error instanceof ApiError ? query.error.status : null,
    refetch: query.refetch,
  }
}
