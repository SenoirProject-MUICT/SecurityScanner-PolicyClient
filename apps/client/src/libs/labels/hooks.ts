import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { compareNames } from '../format/index.ts'
import i18n from '../i18n/index.ts'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { labelMutationKeys, labelQueryKeys } from './query-keys'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { listPolicies } from '@/libs/policies'
import { chooseLabelPolicies, createLabel, deleteLabel, listLabels, mergeLabel, updateLabel } from './index'
import { MAX_CHOICES_PER_REQUEST, type LabelInput, type PolicyChoice, type PolicyLabel } from './types'
import { labelColor } from './tone'

/** Reads the workspace's label library alone, for places that only need to know how a label looks. */
export function useLabelLibrary<Result = PolicyLabel[]>(select?: (records: PolicyLabel[]) => Result) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  return useQuery({ queryKey: labelQueryKeys.list(workspaceId), queryFn: () => listLabels(workspaceId), enabled: Boolean(workspaceId), select })
}

/** The colour to show a label in: the stored one, or without one the colour its name gives. */
export function useLabelColor(name: string) {
  // A policy may spell a label with other capitals than the library does.
  return labelColor(name, useLabelLibrary((records) => (records.find((record) => record.name === name) ?? records.find((record) => record.name.toLocaleLowerCase() === name.toLocaleLowerCase()))?.color).data)
}

export function useLabels() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { user } = useAuth()
  const labelsQuery = useQuery({ queryKey: labelQueryKeys.list(workspaceId), queryFn: () => listLabels(workspaceId), enabled: Boolean(workspaceId) })
  const policiesQuery = useQuery({ queryKey: policyQueryKeys.list(workspaceId), queryFn: () => listPolicies(workspaceId), enabled: Boolean(workspaceId) })

  // A change to a label can reach any policy: its labels, and a history line.
  const refreshAll = async () => { await Promise.all([labelQueryKeys.list(workspaceId), policyQueryKeys.list(workspaceId), policyQueryKeys.allHistory(workspaceId)].map((queryKey) => queryClient.invalidateQueries({ queryKey }))) }

  const createMutation = useMutation({
    mutationKey: labelMutationKeys.create(workspaceId),
    mutationFn: async (input: LabelInput) => {
      if (!user) throw new Error(i18n.t('policies:labelHooks.signInCreate'))
      if (!workspaceId) throw new Error(i18n.t('policies:labelHooks.workspaceCreate'))
      return createLabel(input, user.id, user.name, workspaceId)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: labelQueryKeys.list(workspaceId) }),
  })
  const updateMutation = useMutation({
    mutationKey: labelMutationKeys.update(workspaceId),
    mutationFn: async ({ id, input }: { id: string; input: LabelInput }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:labelHooks.workspaceUpdate'))
      return updateLabel(id, input, workspaceId)
    },
    onSuccess: refreshAll,
  })
  const removeMutation = useMutation({
    mutationKey: labelMutationKeys.remove(workspaceId),
    mutationFn: async ({ id, removeFromPolicies }: { id: string; removeFromPolicies: boolean }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:labelHooks.workspaceRemove'))
      return deleteLabel(id, workspaceId, removeFromPolicies)
    },
    onSuccess: refreshAll,
  })
  const mergeMutation = useMutation({
    mutationKey: labelMutationKeys.merge(workspaceId),
    mutationFn: async ({ id, targetId }: { id: string; targetId: string }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:labelHooks.workspaceMerge'))
      return mergeLabel(id, targetId, workspaceId)
    },
    onSuccess: refreshAll,
  })

  const policiesMutation = useMutation({
    mutationKey: labelMutationKeys.policies(workspaceId),
    mutationFn: async ({ id, choice: { add, remove } }: { id: string; choice: PolicyChoice }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:labelHooks.workspaceChange'))
      const all = [...add.map((policyId) => ({ policyId, adds: true })), ...remove.map((policyId) => ({ policyId, adds: false }))]
      let updatedCount = 0
      let skipped = 0
      // One request takes so many policies; a longer list goes in turns, and repeating one is safe.
      for (let start = 0; start < all.length; start += MAX_CHOICES_PER_REQUEST) {
        const part = all.slice(start, start + MAX_CHOICES_PER_REQUEST)
        const result = await chooseLabelPolicies(id, { add: part.filter((item) => item.adds).map((item) => item.policyId), remove: part.filter((item) => !item.adds).map((item) => item.policyId) }, workspaceId)
        updatedCount += result.updatedCount
        skipped += result.skippedPolicyIds.length
      }
      return { updatedCount, skipped }
    },
    // Also after a failure: an earlier turn may have gone through.
    onSettled: refreshAll,
  })

  const labelRecords = [...(labelsQuery.data ?? [])].sort((a, b) => compareNames(a.name, b.name))
  const labels = [...new Set([...labelRecords.map((label) => label.name), ...(policiesQuery.data ?? []).flatMap((policy) => policy.labels)])].sort(compareNames)
  /** Refetches the library and the policies and returns every label name that exists now. */
  async function refetchNames() {
    // Both, or a policy list loaded before a rename would still carry the old name.
    const [library, policies] = await Promise.all([labelsQuery.refetch(), policiesQuery.refetch()])
    return [...(library.data ?? []).map((label) => label.name), ...(policies.data ?? []).flatMap((policy) => policy.labels)]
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
    remove: (id: string, removeFromPolicies: boolean) => removeMutation.mutateAsync({ id, removeFromPolicies }),
    merge: (id: string, targetId: string) => mergeMutation.mutateAsync({ id, targetId }),
    choosePolicies: (id: string, choice: PolicyChoice) => policiesMutation.mutateAsync({ id, choice }),
  }
}
