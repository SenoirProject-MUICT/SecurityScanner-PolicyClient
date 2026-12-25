import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { labelMutationKeys, labelQueryKeys } from './query-keys'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { listPolicies } from '@/libs/policies'
import type { Policy } from '@/libs/policies/types'
import { createLabel, deleteLabel, listLabels, updateLabel } from './index'
import type { LabelInput } from './types'

export function useLabels() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { user } = useAuth()
  const labelsQuery = useQuery({ queryKey: labelQueryKeys.list(workspaceId), queryFn: () => listLabels(workspaceId), enabled: Boolean(workspaceId) })
  const policiesQuery = useQuery({ queryKey: policyQueryKeys.list(workspaceId), queryFn: () => listPolicies(workspaceId), enabled: Boolean(workspaceId) })

  const createMutation = useMutation({
    mutationKey: labelMutationKeys.create(workspaceId),
    mutationFn: async (input: LabelInput) => {
      if (!user) throw new Error('Sign in before creating a label.')
      if (!workspaceId) throw new Error('Choose a workspace before creating a label.')
      return createLabel(input, user.id, user.name, workspaceId)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: labelQueryKeys.list(workspaceId) }),
  })
  const updateMutation = useMutation({
    mutationKey: labelMutationKeys.update(workspaceId),
    mutationFn: async ({ id, input }: { id: string; input: LabelInput }) => {
      if (!workspaceId) throw new Error('Choose a workspace before updating a label.')
      return updateLabel(id, input, workspaceId)
    },
    // A rename also adds a history line to each policy that has the label.
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: labelQueryKeys.list(workspaceId) }), queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), queryClient.invalidateQueries({ queryKey: policyQueryKeys.allHistory(workspaceId) })]) },
  })
  const removeMutation = useMutation({
    mutationKey: labelMutationKeys.remove(workspaceId),
    mutationFn: async (id: string) => {
      if (!workspaceId) throw new Error('Choose a workspace before removing a label.')
      return deleteLabel(id, workspaceId)
    },
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: labelQueryKeys.list(workspaceId) }), queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) })]) },
  })

  const labelRecords = [...(labelsQuery.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  const labels = [...new Set([...labelRecords.map((label) => label.name), ...(policiesQuery.data ?? []).flatMap((policy) => policy.labels)])].sort((a, b) => a.localeCompare(b))
  /** Refetches the library and returns every label name that exists now: in it, or on any policy. */
  async function refetchNames() {
    const library = await labelsQuery.refetch()
    // Read from the cache after the wait: the policy list this render captured may be out of date.
    const policies = queryClient.getQueryData<Policy[]>(policyQueryKeys.list(workspaceId)) ?? []
    return [...(library.data ?? []).map((label) => label.name), ...policies.flatMap((policy) => policy.labels)]
  }

  return {
    refetchNames,
    labelRecords,
    labels,
    /** False until the library has loaded once, so there is no last version to keep showing. */
    hasLoaded: labelsQuery.data !== undefined,
    isLoading: Boolean(workspaceId) && labelsQuery.isPending,
    error: labelsQuery.error instanceof Error ? labelsQuery.error.message : '',
    refetch: labelsQuery.refetch,
    create: createMutation.mutateAsync,
    update: (id: string, input: LabelInput) => updateMutation.mutateAsync({ id, input }),
    remove: removeMutation.mutateAsync,
  }
}
