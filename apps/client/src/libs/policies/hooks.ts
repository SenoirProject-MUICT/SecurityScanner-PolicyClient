import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { overviewQueryKeys } from '@/libs/overview/hooks'
import { workspaceSettingsQueryKeys } from '@/libs/workspace-settings/query-keys'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { rememberWorkspaceEmpty } from './empty-workspace'
import { policyMutationKeys, policyQueryKeys } from './query-keys'
import { toDateKey } from './status'
import { compareText } from '../format/index.ts'
import i18n from '../i18n/index.ts'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { approvePolicy, bulkChangePolicies, confirmPolicyRead, createPolicy, deletePolicy, listPolicies, listPolicyActivity, listPolicyHistory, listPolicyReadConfirmations, publishPolicy, rejectPolicy, remindPolicyReadConfirmations, setPolicyReadConfirmation, setPolicyStatus, submitPolicy, updatePolicy, type Policy, type PolicyBulkRequest, type PolicyDraftInput, type PolicyReadRemindResult, type PolicyToggleStatus } from './index'

/** The acting user's calendar date, so the server's history matches the badge they see. */
const localToday = () => toDateKey(new Date())

/** Cancel any in-flight report GET before invalidating so a stale initial fetch cannot overwrite newer state. */
export async function refreshReadConfirmationsReport(
  queryClient: ReturnType<typeof useQueryClient>,
  workspaceId: string,
  policyId?: string,
) {
  const queryKey = policyId
    ? policyQueryKeys.readConfirmations(workspaceId, policyId)
    : policyQueryKeys.allReadConfirmations(workspaceId)
  await queryClient.cancelQueries({ queryKey })
  await queryClient.invalidateQueries({ queryKey })
}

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
    select: (policies) => [...policies].sort((a, b) => compareText(b.updatedAt, a.updatedAt)),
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
  const refreshReadConfirmations = (policyId?: string) =>
    refreshReadConfirmationsReport(queryClient, workspaceId, policyId)

  // A refused change usually means an admin switched policy review or someone else edited this policy.
  const refreshSettings = () => queryClient.invalidateQueries({ queryKey: workspaceSettingsQueryKeys.detail(workspaceId) })
  const refreshOnConflict = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
    refreshActivity(),
    refreshSettings(),
    refreshReadConfirmations(),
  ])

  const createMutation = useMutation({
    mutationKey: policyMutationKeys.create(workspaceId),
    mutationFn: async (input: PolicyDraftInput) => {
      if (!user) throw new Error(i18n.t('policies:policyHooks.signInCreate'))
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceCreate'))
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
      if (!user) throw new Error(i18n.t('policies:policyHooks.signInUpdate'))
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceUpdate'))
      return updatePolicy(id, { ...input, expectedVersion, workspaceId, ownerId: user.id, createdBy: user.name, localDate: localToday() })
    },
    onError: refreshOnConflict,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity(), refreshReadConfirmations()]) },
  })
  const removeMutation = useMutation({
    mutationKey: policyMutationKeys.remove(workspaceId),
    mutationFn: async (id: string) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceRemove'))
      await deletePolicy(id, workspaceId)
    },
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })
  const statusMutation = useMutation({
    mutationKey: policyMutationKeys.setStatus(workspaceId),
    mutationFn: async ({ id, status }: { id: string; status: PolicyToggleStatus }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceStatus'))
      return setPolicyStatus(id, status, workspaceId, localToday())
    },
    onError: refreshOnConflict,
    onSuccess: (updated) => {
      // Merge so creator metadata omitted by the status endpoint stays intact immediately.
      queryClient.setQueryData<Policy[]>(policyQueryKeys.list(workspaceId), (current) =>
        current ? current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)) : current,
      )
      void Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity(), refreshReadConfirmations()])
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
      if (latest.isError) throw latest.error ?? new Error(i18n.t('policies:policyHooks.latestState'))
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
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceSubmit'))
      return submitPolicy(id, workspaceId, note, expectedVersion)
    },
    onError: refreshOnConflict,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity()]) },
  })
  const reviewMutation = useMutation({
    mutationKey: policyMutationKeys.review(workspaceId),
    mutationFn: async ({ id, decision, note, expectedVersion }: { id: string; decision: 'approve' | 'reject'; note: string; expectedVersion: number }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceReview'))
      if (decision === 'reject') return rejectPolicy(id, workspaceId, note, expectedVersion)
      return approvePolicy(id, workspaceId, note, expectedVersion, localToday())
    },
    onError: refreshOnConflict,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity(), refreshReadConfirmations()]) },
  })

  const publishMutation = useMutation({
    mutationKey: policyMutationKeys.publish(workspaceId),
    mutationFn: async (id: string) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspacePublish'))
      return publishPolicy(id, workspaceId, localToday())
    },
    onError: refreshSettings,
    onSuccess: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }), refreshActivity(), refreshReadConfirmations()]) },
  })
  const bulkMutation = useMutation({
    mutationKey: policyMutationKeys.bulk(workspaceId),
    mutationFn: async (input: Omit<PolicyBulkRequest, 'localDate'>) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceBulk'))
      return bulkChangePolicies(workspaceId, { ...input, localDate: localToday() })
    },
    onSettled: () => {
      // Never block mutateAsync on paused query invalidations when the browser goes offline.
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
        refreshActivity(),
        refreshReadConfirmations(),
        queryClient.invalidateQueries({ queryKey: ['audit-log'] }),
      ])
    },
  })

  const confirmReadMutation = useMutation({
    mutationKey: policyMutationKeys.confirmRead(workspaceId),
    mutationFn: async ({ id, expectedVersion }: { id: string; expectedVersion: number }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceConfirm'))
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
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
        refreshReadConfirmations(result.policyId),
      ])
    },
  })

  const [readSettingPolicyId, setReadSettingPolicyId] = useState<string | null>(null)
  const readSettingRef = useRef<Set<string>>(new Set())
  const readSettingMutation = useMutation({
    mutationKey: policyMutationKeys.setReadConfirmation(workspaceId),
    mutationFn: async ({ id, required }: { id: string; required: boolean }) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceSetting'))
      return setPolicyReadConfirmation(id, workspaceId, required)
    },
    onError: refreshOnConflict,
    onSuccess: (result) => {
      // Update only after the server responds; the switch never flips optimistically.
      queryClient.setQueryData<Policy[]>(policyQueryKeys.list(workspaceId), (current) =>
        current
          ? current.map((item) =>
              item.id === result.policyId
                ? {
                    ...item,
                    readConfirmationRequired: result.required,
                    readConfirmationVersion: result.readConfirmationVersion,
                    needsReadConfirmation:
                      result.required && item.status === 'active' && item.readConfirmedVersion !== result.readConfirmationVersion,
                  }
                : item,
            )
          : current,
      )
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: policyQueryKeys.list(workspaceId) }),
        refreshReadConfirmations(result.policyId),
        refreshActivity(),
      ])
    },
  })

  async function setReadConfirmation(id: string, required: boolean) {
    if (readSettingRef.current.has(id)) return undefined
    readSettingRef.current.add(id)
    setReadSettingPolicyId(id)
    try {
      return await readSettingMutation.mutateAsync({ id, required })
    } finally {
      readSettingRef.current.delete(id)
      setReadSettingPolicyId((current) => (current === id ? null : current))
    }
  }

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
    setReadConfirmation,
    isReadSettingUpdating: readSettingPolicyId !== null,
    readSettingPolicyId,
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

export type PolicyReadRemindOutcome =
  | { kind: 'busy' }
  | { kind: 'sent'; result: PolicyReadRemindResult }
  | { kind: 'nobody' }
  | { kind: 'cooldown'; nextRemindAt: string | null; message: string }
  | { kind: 'error'; message: string }

const remindFallbackError = () => i18n.t('policies:policyHooks.remindFailed')
const remindedTodayCopy = () => i18n.t('policies:policyHooks.remindedToday')

export function usePolicyReadConfirmations(
  policyId: string | undefined,
  enabled: boolean,
  expectedVersion?: number,
) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const [nextRemindByKey, setNextRemindByKey] = useState<Record<string, string>>({})
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [isReminding, setIsReminding] = useState(false)
  const [mismatchSettledKey, setMismatchSettledKey] = useState('')
  const remindingRef = useRef(false)
  const lastMismatchRefreshRef = useRef('')
  const scopeKey = workspaceId && policyId ? `${workspaceId}:${policyId}` : ''
  const isEnabled = Boolean(workspaceId && policyId && enabled)
  const nextRemindAt = scopeKey ? (nextRemindByKey[scopeKey] ?? null) : null
  const remindedToday = Boolean(nextRemindAt && Date.parse(nextRemindAt) > nowMs)

  // Clear cooldown automatically if the sheet stays open past nextRemindAt.
  useEffect(() => {
    if (!nextRemindAt) return
    const remaining = Date.parse(nextRemindAt) - Date.now()
    if (remaining <= 0) return
    const timer = window.setTimeout(() => setNowMs(Date.now()), Math.min(remaining + 50, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [nextRemindAt])

  const query = useQuery({
    queryKey: policyQueryKeys.readConfirmations(workspaceId, policyId ?? ''),
    queryFn: () => listPolicyReadConfirmations(policyId!, workspaceId),
    enabled: isEnabled,
  })

  const reportVersion = query.data?.readConfirmationVersion
  const versionMismatch = Boolean(
    isEnabled &&
      expectedVersion !== undefined &&
      reportVersion !== undefined &&
      reportVersion !== expectedVersion,
  )
  const reportIsNewer = Boolean(
    versionMismatch &&
      expectedVersion !== undefined &&
      reportVersion !== undefined &&
      reportVersion > expectedVersion,
  )
  const mismatchKey = versionMismatch ? `${scopeKey}:${expectedVersion}:${reportVersion}` : ''
  const matchingReport = versionMismatch ? undefined : query.data

  // Automatically refresh once per mismatched version pair:
  // older report -> cancel and refetch report; newer report -> refresh the policy list so it catches up.
  useEffect(() => {
    if (!mismatchKey) {
      if (reportVersion !== undefined && expectedVersion !== undefined && reportVersion === expectedVersion) {
        lastMismatchRefreshRef.current = ''
      }
      return
    }
    if (!policyId || !workspaceId || lastMismatchRefreshRef.current === mismatchKey) return
    lastMismatchRefreshRef.current = mismatchKey
    let cancelled = false
    const refresh = reportIsNewer
      ? queryClient.refetchQueries({ queryKey: policyQueryKeys.list(workspaceId), type: 'active' })
      : refreshReadConfirmationsReport(queryClient, workspaceId, policyId)
    void refresh.finally(() => {
      if (!cancelled) setMismatchSettledKey(mismatchKey)
    })
    return () => { cancelled = true }
  }, [expectedVersion, mismatchKey, policyId, queryClient, reportIsNewer, reportVersion, workspaceId])

  const refetch = async () => {
    if (mismatchKey) {
      lastMismatchRefreshRef.current = mismatchKey
      setMismatchSettledKey('')
    }
    const listRefresh = reportIsNewer
      ? queryClient.refetchQueries({ queryKey: policyQueryKeys.list(workspaceId), type: 'active' })
      : Promise.resolve()
    const [, result] = await Promise.all([listRefresh, query.refetch()])
    const nextReportVersion = result.data?.readConfirmationVersion
    if (
      mismatchKey &&
      nextReportVersion !== undefined &&
      expectedVersion !== undefined &&
      nextReportVersion !== expectedVersion
    ) {
      setMismatchSettledKey(mismatchKey)
    }
    return result
  }

  const remindMutation = useMutation({
    mutationKey: policyMutationKeys.remindReadConfirmations(workspaceId),
    mutationFn: async (targetId: string) => {
      if (!workspaceId) throw new Error(i18n.t('policies:policyHooks.workspaceRemind'))
      return remindPolicyReadConfirmations(targetId, workspaceId)
    },
    onSettled: (_data, _error, targetId) => {
      void refreshReadConfirmationsReport(queryClient, workspaceId, targetId)
    },
  })

  function rememberCooldown(nextRemindAtValue: string | null | undefined) {
    if (!scopeKey || !nextRemindAtValue) return
    setNowMs(Date.now())
    setNextRemindByKey((current) => ({ ...current, [scopeKey]: nextRemindAtValue }))
  }

  async function remind(): Promise<PolicyReadRemindOutcome> {
    if (!policyId || !workspaceId) return { kind: 'error', message: remindFallbackError() }
    if (remindingRef.current) return { kind: 'busy' }
    remindingRef.current = true
    setIsReminding(true)
    try {
      const result = await remindMutation.mutateAsync(policyId)
      if (result.nextRemindAt) rememberCooldown(result.nextRemindAt)
      if (result.remindedCount === 0 && result.pendingCount === 0) {
        return { kind: 'nobody' }
      }
      return { kind: 'sent', result }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === HttpStatus.Conflict && cause.reason === 'cooldown') {
        const nextValue = typeof cause.body?.nextRemindAt === 'string' ? cause.body.nextRemindAt : null
        rememberCooldown(nextValue ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString())
        return { kind: 'cooldown', nextRemindAt: nextValue, message: remindedTodayCopy() }
      }
      return { kind: 'error', message: remindFallbackError() }
    } finally {
      remindingRef.current = false
      setIsReminding(false)
    }
  }

  return {
    report: matchingReport,
    isLoading:
      isEnabled &&
      (query.isPending ||
        (query.isFetching && !matchingReport) ||
        (versionMismatch && !query.isError && mismatchSettledKey !== mismatchKey)),
    isFetching: query.isFetching,
    isError: query.isError || Boolean(versionMismatch && !query.isFetching && mismatchSettledKey === mismatchKey),
    error: query.error instanceof Error ? query.error.message : '',
    refetch,
    remind,
    isReminding,
    nextRemindAt,
    remindedToday,
  }
}
