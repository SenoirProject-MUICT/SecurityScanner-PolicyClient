import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { overviewQueryKeys } from '@/libs/overview/hooks'
import { workspaceSettingsQueryKeys } from '@/libs/workspace-settings/query-keys'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { rememberWorkspaceEmpty } from './empty-workspace'
import { policyMutationKeys, policyQueryKeys } from './query-keys'
import { toDateKey } from './status'
import { approvePolicy, bulkChangePolicies, confirmPolicyRead, createPolicy, deletePolicy, listPolicies, listPolicyActivity, listPolicyHistory, publishPolicy, rejectPolicy, setPolicyStatus, submitPolicy, updatePolicy, type Policy, type PolicyBulkRequest, type PolicyDraftInput, type PolicyToggleStatus } from './index'

/** The acting user's calendar date, so the server's history matches the badge they see. */
const localToday = () => toDateKey(new Date())

export function usePolicies() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { user } = useAuth()
  const [pendingStatusById, setPendingStatusById] = useState<Record<string, PolicyToggleStatus>>({})
  const pendingStatusRef = useRef(new Set<string>())
  const policiesQuery = useQuery({
    queryKey: policyQueryKeys.list(workspaceId),
    queryFn: () => listPolicies(workspaceId),
    enabled: Boolean(workspaceId),
    select: (policies) => [...policies].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  })
  const activityQuery = useQuery({
    queryKey: policyQueryKeys.activity(workspaceId),
    queryFn: () => listPolicyActivity(workspaceId),
    enabled: Boolean(workspaceId),
  })

  const isLoaded = policiesQuery.isSuccess && activityQuery.isSuccess
  const isEmpty = !policiesQuery.data?.length && !activityQuery.data?.length
  useEffect(() => {
    if (user && workspaceId && isLoaded) rememberWorkspaceEmpty(user.id, workspaceId, isEmpty)
  }, [user, workspaceId, isLoaded, isEmpty])

  const refreshActivity = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: policyQueryKeys.activity(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: policyQueryKeys.allHistory(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: overviewQueryKeys.all(workspaceId) }),
  ])

  // A refused change usually means an admin switched policy review or someone else edited this policy.
  const refreshSettings = () => queryClient.invalidateQueries({ queryKey: workspaceSettingsQueryKeys.detail(workspaceId) })
  const refreshOnConflict = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
    refreshActivity(),
    refreshSettings(),
  ])

  const createMutation = useMutation({
    mutationKey: policyMutationKeys.create(workspaceId),
    mutationFn: async (input: PolicyDraftInput) => {
      if (!user) throw new Error('Sign in before creating a policy.')
      if (!workspaceId) throw new Error('Choose a workspace before creating a policy.')
      // The server records the activity entry (added, and draft or scheduled) with the change.
      return createPolicy({ ...input, workspaceId, ownerId: user.id, createdBy: user.name, localDate: localToday() })
    },
    onError: refreshSettings,
    onSuccess: async () => {
      // Forget at once: a reload must not wait for the lists below to say so.
      if (user) rememberWorkspaceEmpty(user.id, workspaceId, false)
      await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()])
    },
  })
  const updateMutation = useMutation({
    mutationKey: policyMutationKeys.update(workspaceId),
    mutationFn: async ({ id, input, expectedVersion }: { id: string; input: PolicyDraftInput; expectedVersion: number }) => {
      if (!user) throw new Error('Sign in before updating a policy.')
      if (!workspaceId) throw new Error('Choose a workspace before updating a policy.')
      return updatePolicy(id, { ...input, expectedVersion, workspaceId, ownerId: user.id, createdBy: user.name, localDate: localToday() })
    },
    onError: refreshOnConflict,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })
  const removeMutation = useMutation({
    mutationKey: policyMutationKeys.remove(workspaceId),
    mutationFn: async (id: string) => {
      if (!workspaceId) throw new Error('Choose a workspace before removing a policy.')
      await deletePolicy(id, workspaceId)
    },
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })
  const statusMutation = useMutation({
    mutationKey: policyMutationKeys.setStatus(workspaceId),
    mutationFn: async ({ id, status }: { id: string; status: PolicyToggleStatus }) => {
      if (!workspaceId) throw new Error('Choose a workspace before changing policy status.')
      return setPolicyStatus(id, status, workspaceId, localToday())
    },
    onError: refreshOnConflict,
    onSuccess: (updated) => {
      // Merge so creator metadata omitted by the status endpoint stays intact immediately.
      queryClient.setQueryData<Policy[]>(policyQueryKeys.list(workspaceId), (current) =>
        current ? current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)) : current,
      )
      void Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()])
    },
  })

  function clearPendingStatus(id: string) {
    pendingStatusRef.current.delete(id)
    setPendingStatusById((current) => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }

  async function setStatus(id: string, status: PolicyToggleStatus) {
    pendingStatusRef.current.add(id)
    setPendingStatusById((current) => ({ ...current, [id]: status }))
    try {
      return await statusMutation.mutateAsync({ id, status })
    } finally {
      clearPendingStatus(id)
    }
  }

  async function setStatusIfChanged(
    id: string,
    target: PolicyToggleStatus,
  ): Promise<
    | { outcome: 'busy' }
    | { outcome: 'skipped' }
    | { outcome: 'deleted' }
    | { outcome: 'updated'; policy: Policy }
  > {
    if (pendingStatusRef.current.has(id)) return { outcome: 'busy' }
    pendingStatusRef.current.add(id)
    setPendingStatusById((current) => ({ ...current, [id]: target }))
    try {
      // Recheck latest server state inside the pending guard so the UI shows saving immediately
      // and duplicate clicks cannot fire a second request.
      const latest = await policiesQuery.refetch()
      if (latest.isError) throw latest.error ?? new Error('Could not load the latest policy state.')
      const fresh = latest.data?.find((item) => item.id === id)
      if (!fresh) return { outcome: 'deleted' }
      if (fresh.status === target) return { outcome: 'skipped' }
      const policy = await statusMutation.mutateAsync({ id: fresh.id, status: target })
      return { outcome: 'updated', policy }
    } finally {
      clearPendingStatus(id)
    }
  }
  const submitMutation = useMutation({
    mutationKey: policyMutationKeys.submit(workspaceId),
    mutationFn: async ({ id, note, expectedVersion }: { id: string; note: string; expectedVersion?: number }) => {
      if (!workspaceId) throw new Error('Choose a workspace before submitting a policy.')
      return submitPolicy(id, workspaceId, note, expectedVersion)
    },
    onError: refreshOnConflict,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })
  const reviewMutation = useMutation({
    mutationKey: policyMutationKeys.review(workspaceId),
    mutationFn: async ({ id, decision, note, expectedVersion }: { id: string; decision: 'approve' | 'reject'; note: string; expectedVersion: number }) => {
      if (!workspaceId) throw new Error('Choose a workspace before reviewing a policy.')
      if (decision === 'reject') return rejectPolicy(id, workspaceId, note, expectedVersion)
      return approvePolicy(id, workspaceId, note, expectedVersion, localToday())
    },
    onError: refreshOnConflict,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })

  const publishMutation = useMutation({
    mutationKey: policyMutationKeys.publish(workspaceId),
    mutationFn: async (id: string) => {
      if (!workspaceId) throw new Error('Choose a workspace before publishing a policy.')
      return publishPolicy(id, workspaceId, localToday())
    },
    onError: refreshSettings,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })
  const bulkMutation = useMutation({
    mutationKey: policyMutationKeys.bulk(workspaceId),
    mutationFn: async (input: Omit<PolicyBulkRequest, 'localDate'>) => {
      if (!workspaceId) throw new Error('Choose a workspace before changing policies.')
      return bulkChangePolicies(workspaceId, { ...input, localDate: localToday() })
    },
    onSettled: () => {
      // Never block mutateAsync on paused query invalidations when the browser goes offline.
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
        refreshActivity(),
        queryClient.invalidateQueries({ queryKey: ['audit-log'] }),
      ])
    },
  })

  const confirmReadMutation = useMutation({
    mutationKey: policyMutationKeys.confirmRead(workspaceId),
    mutationFn: async ({ id, expectedVersion }: { id: string; expectedVersion: number }) => {
      if (!workspaceId) throw new Error('Choose a workspace before confirming.')
      return confirmPolicyRead(id, workspaceId, expectedVersion)
    },
    onSuccess: (result) => {
      // Update only after the server responds; never optimistically show confirmation.
      queryClient.setQueryData<Policy[]>(policyQueryKeys.list(workspaceId), (current) =>
        current
          ? current.map((item) =>
              item.id === result.policyId
                ? {
                    ...item,
                    readConfirmedVersion: result.policyVersion,
                    readConfirmedAt: result.confirmedAt,
                    needsReadConfirmation: false,
                  }
                : item,
            )
          : current,
      )
      void queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) })
    },
  })

  return {
    policies: policiesQuery.data ?? [],
    activity: activityQuery.data ?? [],
    isLoading: Boolean(workspaceId) && policiesQuery.isPending,
    error: policiesQuery.error instanceof Error ? policiesQuery.error.message : '',
    refetch: () => Promise.all([policiesQuery.refetch(), activityQuery.refetch()]),
    create: createMutation.mutateAsync,
    update: (id: string, input: PolicyDraftInput, expectedVersion: number) => updateMutation.mutateAsync({ id, input, expectedVersion }),
    remove: removeMutation.mutateAsync,
    setStatus,
    setStatusIfChanged,
    pendingStatusById,
    isStatusUpdating: Object.keys(pendingStatusById).length > 0,
    statusUpdatingPolicyId: Object.keys(pendingStatusById)[0] ?? null,
    submit: (id: string, note = '', expectedVersion?: number) => submitMutation.mutateAsync({ id, note, expectedVersion }),
    approve: (id: string, note: string, expectedVersion: number) => reviewMutation.mutateAsync({ id, decision: 'approve', note, expectedVersion }),
    reject: (id: string, note: string, expectedVersion: number) => reviewMutation.mutateAsync({ id, decision: 'reject', note, expectedVersion }),
    publish: publishMutation.mutateAsync,
    confirmRead: (id: string, expectedVersion: number) => confirmReadMutation.mutateAsync({ id, expectedVersion }),
    isConfirmingRead: confirmReadMutation.isPending,
    bulkChange: bulkMutation.mutateAsync,
    isBulkUpdating: bulkMutation.isPending,
    refetchPolicies: policiesQuery.refetch,
    isWorkflowUpdating: submitMutation.isPending || reviewMutation.isPending || publishMutation.isPending,
  }
}

export function usePolicyHistory(policyId: string | undefined) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const historyQuery = useQuery({
    queryKey: policyQueryKeys.history(workspaceId, policyId ?? ''),
    queryFn: () => listPolicyHistory(policyId!, workspaceId),
    enabled: Boolean(workspaceId && policyId),
  })
  return {
    events: historyQuery.data ?? [],
    isLoading: Boolean(workspaceId && policyId) && historyQuery.isPending,
    error: historyQuery.error instanceof Error ? historyQuery.error.message : '',
    refetch: historyQuery.refetch,
  }
}
