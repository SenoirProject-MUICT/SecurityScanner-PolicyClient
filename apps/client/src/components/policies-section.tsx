import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowDownUp, Check, ListChecks, ListFilter, Plus, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { PolicyBulkDialogs, type BulkConfirmState, type BulkUnknownOutcomeState } from '@/components/policy-bulk-dialogs'
import { PolicyEntry } from '@/components/policy-entry'
import { PolicyExport } from '@/components/policy-export'
import { PolicyFilterSheet } from '@/components/policy-filter-sheet'
import { PolicySchedule } from '@/components/policy-schedule'
import { PolicySelectionBar } from '@/components/policy-selection-bar'
import { PolicyActionsSheet } from '@/components/policy-actions-sheet'
import { PolicyPreviewSheet, type PolicyToggleResult } from '@/components/policy-preview-sheet'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { ApiError } from '@/libs/api/client'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useLabels } from '@/libs/labels/hooks'
import { POLICY_SEVERITIES } from '@/libs/policies'
import { needsPolicyReadConfirmation } from '@/libs/policies/read-confirmation'
import {
  bulkDoneMessage,
  bulkFailureRowText,
  bulkLiveSummary,
  bulkPartialNotice,
  POLICY_BULK_FORBIDDEN_MESSAGE,
  summarizeBulkResults,
  withBulkRefreshFailed,
  type PolicyBulkAction,
  type PolicyBulkRequest,
  type PolicyBulkResult,
} from '@/libs/policies/bulk'
import { severityLabel } from '@/libs/scan-reviews/format'
import type { Policy, PolicyToggleStatus } from '@/libs/policies'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import {
  computeFacetCounts,
  filterAndSortPolicies,
  getYourTurnReasons,
  isYourTurn,
  parsePolicySort,
  POLICY_SORT_OPTIONS,
  POLICY_STATE_OPTIONS,
  type PolicyLibraryTab,
  type PolicySortKey,
} from '@/libs/policies/library'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import './policies.css'

type DisplayView = 'list' | 'calendar'

const INITIAL_FEED_COUNT = 30
const FEED_STEP = 30

export function PoliciesSection({
  workspaceId = '',
  policies,
  isLoading,
  loadError,
  onRetry,
  onOpenPolicy,
  onCreate,
  onOpenStarters,
  canCreate,
  canEdit,
  canDelete,
  canToggle = false,
  canExport = false,
  canReview = canCreate,
  offline = false,
  pendingStatusById,
  onEdit,
  onDuplicate,
  onDelete,
  onToggleStatus,
  onBulkChange,
  onRefreshPolicies,
}: {
  workspaceId?: string
  policies: Policy[]
  isLoading: boolean
  loadError: string
  onRetry?: () => void
  onOpenPolicy: (policy: Policy) => void
  onCreate: () => void
  onOpenStarters?: () => void
  /** A reviewer never creates: no header button, no empty-state CTA. */
  canCreate: boolean
  canEdit: boolean
  canDelete: boolean
  /** Owners and security admins can turn approved policies on or off. */
  canToggle?: boolean
  /** Owners and security admins can export policies to Markdown. */
  canExport?: boolean
  /** Only writers/admins see Your turn. */
  canReview?: boolean
  offline?: boolean
  pendingStatusById?: Readonly<Record<string, PolicyToggleStatus>>
  onEdit: (policy: Policy) => void
  onDuplicate?: (policy: Policy) => void
  onDelete: (policy: Policy) => void
  onToggleStatus?: (policy: Policy, next: PolicyToggleStatus, options?: { quiet?: boolean }) => Promise<PolicyToggleResult | void> | void
  onBulkChange?: (input: Omit<PolicyBulkRequest, 'localDate'>) => Promise<PolicyBulkResult[]>
  onRefreshPolicies?: () => Promise<Policy[] | undefined>
}) {
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const isMobile = useIsMobile()
  const { labels } = useLabels()
  const { reviewEnabled } = useWorkspaceSettings()
  const reviewOn = Boolean(reviewEnabled)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const selectButtonRef = useRef<HTMLButtonElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const feedRef = useRef<HTMLDivElement>(null)
  const previewOriginIdRef = useRef<string | null>(null)
  const restoreSelectFocusRef = useRef(false)
  const [now] = useState(() => new Date())
  const [filterOpen, setFilterOpen] = useState(false)
  const [actionsPolicyId, setActionsPolicyId] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<{ policyId: string; anchorIndex: number } | null>(null)
  const [visibleCount, setVisibleCount] = useState(INITIAL_FEED_COUNT)
  const [pinned, setPinned] = useState<{ viewKey: string; ids: string[] } | null>(null)
  const [selectWorkspaceId, setSelectWorkspaceId] = useState(workspaceId)
  const [selectViewKey, setSelectViewKey] = useState<string | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [selectedIdSet, setSelectedIdSet] = useState<Set<string>>(() => new Set())
  const [bulkErrorsById, setBulkErrorsById] = useState<Record<string, string>>({})
  const [bulkNotice, setBulkNotice] = useState<{ kind: 'error' | 'info'; message: string } | null>(null)
  const [bulkLiveMessage, setBulkLiveMessage] = useState('')
  const [bulkConfirm, setBulkConfirm] = useState<BulkConfirmState | null>(null)
  const [bulkBusyAction, setBulkBusyAction] = useState<PolicyBulkAction | null>(null)
  const [bulkUnknown, setBulkUnknown] = useState<BulkUnknownOutcomeState | null>(null)

  // Reset select mode immediately when switching workspaces so invisible policies never stay selected.
  if (selectWorkspaceId !== workspaceId) {
    setSelectWorkspaceId(workspaceId)
    if (selecting) setSelecting(false)
    if (selectedIdSet.size > 0) setSelectedIdSet(new Set())
    if (Object.keys(bulkErrorsById).length > 0) setBulkErrorsById({})
    if (bulkNotice) setBulkNotice(null)
    if (bulkConfirm) setBulkConfirm(null)
    if (bulkUnknown) setBulkUnknown(null)
    if (bulkBusyAction) setBulkBusyAction(null)
  }

  const query = searchParams.get('q') ?? ''
  const rawTab = searchParams.get('tab')
  const hasPoliciesToRead = useMemo(
    () => policies.some(needsPolicyReadConfirmation),
    [policies],
  )
  const showYourTurnTab = canReview || hasPoliciesToRead || rawTab === 'turn'
  const tab: PolicyLibraryTab = showYourTurnTab && rawTab === 'turn' ? 'turn' : 'all'
  const statusParam = searchParams.get('status')
  const selectedStatus =
    statusParam &&
    POLICY_STATE_OPTIONS.some((option) => option.value === statusParam) &&
    (reviewOn || (statusParam !== 'pending' && statusParam !== 'rejected'))
      ? statusParam
      : ''
  const selectedLabels = useMemo(() => searchParams.getAll('label'), [searchParams])
  const selectedAuthors = useMemo(() => searchParams.getAll('author'), [searchParams])
  const selectedSeverities = useMemo(() => {
    const requested = searchParams.getAll('severity')
    return POLICY_SEVERITIES.filter((severity) => requested.includes(severity))
  }, [searchParams])
  const sort: PolicySortKey = parsePolicySort(searchParams.get('sort'))
  const displayView: DisplayView = searchParams.get('view') === 'calendar' ? 'calendar' : 'list'

  const yourTurnCount = useMemo(
    () =>
      showYourTurnTab
        ? policies.filter((policy) => isYourTurn(policy, { reviewEnabled: reviewOn, canReview, now })).length
        : 0,
    [canReview, now, policies, reviewOn, showYourTurnTab],
  )

  const facets = useMemo(
    () => computeFacetCounts(policies, labels, now),
    [labels, now, policies],
  )

  const authorById = useMemo(
    () => new Map(facets.authors.map((author) => [author.id, author])),
    [facets.authors],
  )

  const filtered = useMemo(
    () =>
      filterAndSortPolicies(policies, {
        tab,
        query,
        status: selectedStatus,
        labels: selectedLabels,
        authors: selectedAuthors,
        severities: selectedSeverities,
        sort,
        reviewEnabled: reviewOn,
        canReview,
        now,
      }),
    [canReview, now, policies, query, reviewOn, selectedAuthors, selectedLabels, selectedSeverities, selectedStatus, sort, tab],
  )

  // Keep rows in place after a toggle until the user reloads, sorts, or filters.
  const viewKey = useMemo(
    () => viewKeyFromParams(searchParams, showYourTurnTab),
    [searchParams, showYourTurnTab],
  )
  const pinnedIds = pinned?.viewKey === viewKey ? pinned.ids : null

  const displayed = useMemo(() => {
    if (!pinnedIds) return filtered
    const byId = new Map(policies.map((policy) => [policy.id, policy]))
    const kept: Policy[] = []
    const seen = new Set<string>()
    for (const id of pinnedIds) {
      const current = byId.get(id)
      if (!current) continue
      kept.push(current)
      seen.add(id)
    }
    const added = filtered.filter((policy) => !seen.has(policy.id))
    return added.length > 0 ? [...kept, ...added] : kept
  }, [filtered, pinnedIds, policies])

  const displayedById = useMemo(
    () => new Map(displayed.map((policy) => [policy.id, policy])),
    [displayed],
  )
  // Handle external URL/filter/tab/view changes (e.g. Back/Forward) while selecting so hidden rows never stay selected.
  if (selecting && selectViewKey !== null && selectViewKey !== viewKey) {
    setSelectViewKey(viewKey)
    if (displayView === 'calendar') {
      setSelecting(false)
      setSelectedIdSet(new Set())
      setBulkErrorsById({})
      setBulkNotice(null)
      setBulkConfirm(null)
    } else if (selectedIdSet.size > 0) {
      const nextVisibleIds = new Set(displayed.map((policy) => policy.id))
      const dropped = [...selectedIdSet].filter((id) => !nextVisibleIds.has(id))
      if (dropped.length > 0) {
        setSelectedIdSet(new Set([...selectedIdSet].filter((id) => nextVisibleIds.has(id))))
        const notice =
          dropped.length === 1
            ? '1 selected policy is no longer shown and was unselected.'
            : `${dropped.length} selected policies are no longer shown and were unselected.`
        setBulkNotice({ kind: 'info', message: notice })
        setBulkLiveMessage(notice)
      }
    }
  }
  // Derive visible selection so deleted or filtered-away rows can never remain silently selected.
  const selectedIds = useMemo(
    () => (selecting ? displayed.filter((policy) => selectedIdSet.has(policy.id)).map((policy) => policy.id) : []),
    [displayed, selectedIdSet, selecting],
  )
  const selectedPolicies = useMemo(
    () => selectedIds.map((id) => displayedById.get(id)).filter((policy): policy is Policy => Boolean(policy)),
    [displayedById, selectedIds],
  )
  const allDisplayedSelected = displayed.length > 0 && selectedIds.length === displayed.length
  const canBulkAct = Boolean(onBulkChange) && (canToggle || canDelete || (canExport && Boolean(workspaceId)))

  const exitSelectMode = useCallback((options?: { restoreFocus?: boolean }) => {
    restoreSelectFocusRef.current = Boolean(options?.restoreFocus)
    setSelecting(false)
    setSelectViewKey(null)
    setSelectedIdSet(new Set())
    setBulkErrorsById({})
    setBulkNotice(null)
    setBulkConfirm(null)
  }, [])

  const enterSelectMode = useCallback(() => {
    if (!canBulkAct || displayed.length === 0) return
    setPreviewState(null)
    setActionsPolicyId(null)
    setSelectedIdSet(new Set())
    setBulkErrorsById({})
    setBulkNotice(null)
    setBulkLiveMessage('')
    setSelectViewKey(viewKey)
    setSelecting(true)
    requestAnimationFrame(() => {
      const firstRow = feedRef.current?.querySelector<HTMLElement>('[role="checkbox"]')
      if (firstRow) firstRow.focus()
    })
  }, [canBulkAct, displayed.length, viewKey])

  // Restore focus to Select (desktop) or More policy actions (phone) after leaving select mode.
  useEffect(() => {
    if (selecting || !restoreSelectFocusRef.current) return
    restoreSelectFocusRef.current = false
    requestAnimationFrame(() => {
      if (selectButtonRef.current) {
        selectButtonRef.current.focus()
        return
      }
      document.querySelector<HTMLElement>('.library-more-actions')?.focus()
    })
  }, [selecting])

  // Escape exits select mode when no dialog, sheet, popover, or menu is open.
  useEffect(() => {
    if (!selecting || bulkBusyAction) return
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (bulkConfirm || bulkUnknown || filterOpen) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      exitSelectMode({ restoreFocus: true })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bulkBusyAction, bulkConfirm, bulkUnknown, exitSelectMode, filterOpen, selecting])

  function toggleSelectPolicy(policy: Policy) {
    if (bulkBusyAction) return
    const next = new Set(selectedIdSet)
    const adding = !next.has(policy.id)
    if (adding) next.add(policy.id)
    else next.delete(policy.id)
    setSelectedIdSet(next)
    if (!adding && bulkErrorsById[policy.id]) {
      setBulkErrorsById((current) => {
        const copy = { ...current }
        delete copy[policy.id]
        return copy
      })
    }
    const count = displayed.filter((item) => next.has(item.id)).length
    setBulkLiveMessage(`${count} ${count === 1 ? 'policy' : 'policies'} selected`)
  }

  function toggleSelectAll() {
    if (bulkBusyAction) return
    if (allDisplayedSelected) {
      setSelectedIdSet(new Set())
      setBulkErrorsById({})
      setBulkLiveMessage('0 policies selected')
      return
    }
    const next = new Set(displayed.map((policy) => policy.id))
    setSelectedIdSet(next)
    setBulkLiveMessage(`${next.size} ${next.size === 1 ? 'policy' : 'policies'} selected`)
  }

  function requestBulkAction(action: PolicyBulkAction) {
    if (selectedPolicies.length === 0 || bulkBusyAction || offline) return
    setBulkConfirm({ action, policies: selectedPolicies })
  }

  async function refreshPoliciesOrFail(): Promise<boolean> {
    if (!onRefreshPolicies) return false
    // TanStack Query pauses refetches while offline; treat that as a failed refresh instead of hanging.
    if (typeof navigator !== 'undefined' && !navigator.onLine) return true
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (failed: boolean) => {
        if (settled) return
        settled = true
        window.removeEventListener('offline', onOffline)
        resolve(failed)
      }
      const onOffline = () => finish(true)
      window.addEventListener('offline', onOffline, { once: true })
      onRefreshPolicies().then(
        () => finish(false),
        () => finish(true),
      )
    })
  }

  async function runBulkAction(action: PolicyBulkAction, targets: Policy[]) {
    if (!onBulkChange || targets.length === 0 || bulkBusyAction) return
    setBulkConfirm(null)
    setBulkBusyAction(action)
    setBulkNotice(null)
    setBulkErrorsById({})

    try {
      const results = await onBulkChange({
        action,
        items: targets.map((policy) => ({ id: policy.id, updatedAt: policy.updatedAt })),
      })
      const summary = summarizeBulkResults(results)
      const refreshFailed = await refreshPoliciesOrFail()
      setBulkLiveMessage(bulkLiveSummary(action, summary.changedCount, summary.failed.length))

      if (summary.failed.length === 0) {
        const message = bulkDoneMessage(action, summary.changedCount, summary.notFoundCount)
        const fullMessage = refreshFailed ? withBulkRefreshFailed(message) : message
        if (summary.changedCount > 0) toast.success(fullMessage)
        else toast(fullMessage)
        exitSelectMode({ restoreFocus: true })
        return
      }

      const failedIds = new Set(summary.failed.map((item) => item.id))
      const nextErrors: Record<string, string> = {}
      for (const item of summary.failed) {
        nextErrors[item.id] = bulkFailureRowText(action, item.result)
      }
      const partialMessage = bulkPartialNotice(action, summary.changedCount, summary.failed.length, summary.notFoundCount)
      setSelectedIdSet(failedIds)
      setBulkErrorsById(nextErrors)
      setBulkNotice({
        kind: 'error',
        message: refreshFailed ? withBulkRefreshFailed(partialMessage) : partialMessage,
      })
      requestAnimationFrame(() => {
        const firstFailed = feedRef.current?.querySelector<HTMLElement>('[role="checkbox"][aria-checked="true"]')
        firstFailed?.focus()
      })
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : undefined
      if (status === 403) {
        toast.error(POLICY_BULK_FORBIDDEN_MESSAGE)
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all() })
        void refreshPoliciesOrFail()
        exitSelectMode({ restoreFocus: true })
        return
      }
      if (status === 422) {
        toast.error(cause instanceof Error ? cause.message : 'Could not change these policies.')
        return
      }
      const refreshFailed = await refreshPoliciesOrFail()
      setBulkUnknown({ action, count: targets.length, refreshFailed })
    } finally {
      setBulkBusyAction(null)
    }
  }

  const actionsPolicy = useMemo(
    () => (actionsPolicyId ? policies.find((policy) => policy.id === actionsPolicyId) ?? null : null),
    [actionsPolicyId, policies],
  )

  function handleToggleStatus(policy: Policy, next: PolicyToggleStatus, options?: { quiet?: boolean }) {
    if (!onToggleStatus) return
    if (!pinnedIds) setPinned({ viewKey, ids: filtered.map((item) => item.id) })
    return onToggleStatus(policy, next, options)
  }

  const openPreview = useCallback(
    (policy: Policy) => {
      previewOriginIdRef.current = policy.id
      const index = displayed.findIndex((item) => item.id === policy.id)
      setPreviewState({ policyId: policy.id, anchorIndex: index >= 0 ? index : 0 })
    },
    [displayed],
  )

  const closePreview = useCallback(() => {
    setPreviewState(null)
  }, [])

  const selectPreviewPolicy = useCallback((policyId: string, nextAnchorIndex: number) => {
    setPreviewState({ policyId, anchorIndex: nextAnchorIndex })
  }, [])

  const getPreviewReturnFocusElement = useCallback(() => {
    const id = previewOriginIdRef.current
    if (!id || !feedRef.current) return null
    return feedRef.current.querySelector<HTMLElement>(`[data-policy-id="${CSS.escape(id)}"]`)
  }, [])

  const visible = displayed.slice(0, visibleCount)
  const hasMore = visible.length < displayed.length

  // Keyboard shortcut: press "/" outside inputs to jump straight to search.
  useEffect(() => {
    if (selecting) return
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[role="dialog"]'))
      ) {
        return
      }
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selecting])

  // Progressive rendering for large libraries (300+ policies) without extra dependencies.
  useEffect(() => {
    if (!hasMore || displayView !== 'list') return
    const node = sentinelRef.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((count) => Math.min(displayed.length, count + FEED_STEP))
        }
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [displayView, displayed.length, hasMore])

  function updateParams(mutate: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(searchParams)
    mutate(next)
    if (viewKeyFromParams(next, showYourTurnTab) !== viewKey) setPinned(null)
    setVisibleCount(INITIAL_FEED_COUNT)
    setSearchParams(next, { replace: true })
  }

  function updateTab(nextTab: PolicyLibraryTab) {
    updateParams((next) => {
      if (nextTab === 'turn') next.set('tab', 'turn')
      else next.delete('tab')
    })
  }

  function updateQuery(value: string) {
    updateParams((next) => {
      if (value) next.set('q', value)
      else next.delete('q')
    })
  }

  function updateStatus(value: string) {
    updateParams((next) => {
      if (value) next.set('status', value)
      else next.delete('status')
    })
  }

  function toggleMultiParam(key: 'label' | 'author' | 'severity', value: string) {
    updateParams((next) => {
      const current = next.getAll(key)
      next.delete(key)
      const updated = current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value]
      updated.forEach((item) => next.append(key, item))
    })
  }

  function updateSort(value: PolicySortKey) {
    updateParams((next) => {
      if (value === 'updated-desc') next.delete('sort')
      else next.set('sort', value)
    })
  }

  function updateDisplayView(nextView: DisplayView) {
    updateParams((next) => {
      if (nextView === 'calendar') next.set('view', 'calendar')
      else next.delete('view')
    })
  }

  function clearSheetFilters() {
    updateParams((next) => {
      next.delete('status')
      next.delete('label')
      next.delete('author')
      next.delete('severity')
    })
  }

  function clearAllFilters() {
    updateParams((next) => {
      next.delete('q')
      next.delete('status')
      next.delete('label')
      next.delete('author')
      next.delete('severity')
      next.delete('sort')
    })
  }

  const sheetFilterCount = (selectedStatus ? 1 : 0) + selectedLabels.length + selectedAuthors.length + selectedSeverities.length
  const isFiltered = Boolean(query || sheetFilterCount > 0)
  const sortOption = POLICY_SORT_OPTIONS.find((option) => option.value === sort) ?? POLICY_SORT_OPTIONS[0]
  const stateLabel = selectedStatus
    ? POLICY_STATE_OPTIONS.find((option) => option.value === selectedStatus)?.label ?? selectedStatus
    : ''
  const isEmptyLibrary = !isLoading && !loadError && policies.length === 0 && !isFiltered
  const showAppliedLine = !isLoading && !loadError && (isFiltered || sort !== 'updated-desc')
  const countWord = displayed.length === 1 ? 'policy' : 'policies'
  const headerCount = isLoading || loadError ? '—' : displayed.length
  const exportFiltered = isFiltered || tab === 'turn'
  const exportFilterLabels = exportFiltered
    ? [
        ...(tab === 'turn' ? ['Your turn'] : []),
        ...(selectedStatus ? [stateLabel] : []),
        ...selectedSeverities.map((severity) => `${severityLabel[severity]} severity`),
        ...selectedLabels,
        ...selectedAuthors.map((authorId) => authorById.get(authorId)?.name ?? 'Member'),
        ...(query ? [`“${query}”`] : []),
      ]
    : []
  const exportPolicyIds = exportFiltered ? displayed.map((policy) => policy.id) : undefined
  const showExportButton = !isLoading && !loadError && canExport && Boolean(workspaceId) && policies.length > 0
  const showSelectButton = !isLoading && !loadError && canBulkAct && policies.length > 0 && displayView === 'list'
  const showNewButton = !isLoading && !loadError && canCreate && !isEmptyLibrary
  const selectMenuItem = showSelectButton ? (
    <DropdownMenuItem
      disabled={displayed.length === 0}
      className={displayed.length === 0 ? 'policy-more-item-disabled' : undefined}
      onClick={() => {
        if (displayed.length > 0) enterSelectMode()
      }}
    >
      <ListChecks aria-hidden="true" />
      <span className="policy-more-item-text">
        <span>Select policies</span>
        {displayed.length === 0 && <span className="policy-more-item-hint">No policies to select</span>}
      </span>
    </DropdownMenuItem>
  ) : null

  return (
    <MainPage className={`policy-library${selecting && isMobile ? ' is-selecting-mobile' : ''}`}>
      <MainPageHeader
        title="Policies"
        countTestId="policy-library-count"
        count={<>{headerCount}{!isLoading && !loadError && <span className="sr-only"> {countWord}</span>}</>}
        actions={
          selecting ? (
            isMobile ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={bulkBusyAction !== null}
                onClick={() => exitSelectMode({ restoreFocus: true })}
              >
                Cancel
              </Button>
            ) : undefined
          ) : (
            (showSelectButton || showExportButton || showNewButton) && (
              <>
                {showSelectButton && !isMobile && (
                  <Button
                    ref={selectButtonRef}
                    type="button"
                    variant="outline"
                    size="page"
                    className="library-select"
                    disabled={displayed.length === 0}
                    onClick={enterSelectMode}
                  >
                    <ListChecks aria-hidden="true" />
                    Select
                  </Button>
                )}
                {showExportButton && (
                  <PolicyExport
                    workspaceId={workspaceId}
                    count={displayed.length}
                    policyIds={exportPolicyIds}
                    filterLabels={exportFilterLabels}
                    disabled={displayed.length === 0}
                    onChangeFilters={() => setFilterOpen(true)}
                    extraMenuItems={selectMenuItem}
                  />
                )}
                {!showExportButton && showSelectButton && isMobile && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={displayed.length === 0}
                    onClick={enterSelectMode}
                  >
                    <ListChecks aria-hidden="true" />
                    Select
                  </Button>
                )}
                {showNewButton && (
                  <Button
                    className="primary-action library-new"
                    size={isMobile ? 'icon' : 'page'}
                    aria-label="New policy"
                    onClick={onCreate}
                  >
                    <Plus aria-hidden="true" />
                    {!isMobile && 'New policy'}
                  </Button>
                )}
              </>
            )
          )
        }
      />

      <div className="sr-only" role="status" aria-live="polite">
        {bulkLiveMessage}
      </div>

      {loadError && policies.length > 0 && (
        <StateNotice
          kind="error"
          message={`Couldn’t refresh policies: ${loadError}`}
          action={onRetry ? { label: 'Try again', onClick: onRetry } : undefined}
        />
      )}

      {selecting && (
        <PolicySelectionBar
          workspaceId={workspaceId}
          isMobile={isMobile}
          totalCount={displayed.length}
          selectedIds={selectedIds}
          allSelected={allDisplayedSelected}
          canToggle={canToggle}
          canExport={canExport && Boolean(workspaceId)}
          canDelete={canDelete}
          offline={offline}
          busyAction={bulkBusyAction}
          onToggleSelectAll={toggleSelectAll}
          onCancel={() => exitSelectMode({ restoreFocus: true })}
          onRequestAction={requestBulkAction}
        />
      )}

      {selecting && bulkNotice && (
        <StateNotice kind={bulkNotice.kind} message={bulkNotice.message} />
      )}

      {!isEmptyLibrary && !selecting && (
      <div className="library-toolbar">
        <div className="library-tabs-row">
          <nav className="library-lens-tabs" aria-label="Views">
            <button
              type="button"
              className={`library-lens-tab${tab === 'all' ? ' is-active' : ''}`}
              aria-current={tab === 'all' ? 'page' : undefined}
              onClick={() => updateTab('all')}
            >
              All policies
            </button>
            {showYourTurnTab && (
              <button
                type="button"
                className={`library-lens-tab is-turn${tab === 'turn' ? ' is-active' : ''}`}
                aria-current={tab === 'turn' ? 'page' : undefined}
                onClick={() => updateTab('turn')}
              >
                Your turn
                {!isLoading && !loadError && yourTurnCount > 0 && (
                  <span className="library-lens-count" aria-label={`${yourTurnCount} need action`}>
                    {yourTurnCount}
                  </span>
                )}
              </button>
            )}
          </nav>
          {isMobile && <PolicyViewSwitch value={displayView} onChange={updateDisplayView} />}
        </div>

        <div className="library-toolbar-controls">
          <label className="library-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Search policies</span>
            <Input
              ref={searchInputRef}
              value={query}
              onChange={(event) => updateQuery(event.target.value)}
              placeholder={isMobile ? 'Search' : 'Search titles, text, labels, people'}
            />
            {query ? (
              <button type="button" onClick={() => updateQuery('')} aria-label="Clear search">
                <X aria-hidden="true" />
              </button>
            ) : (
              !isMobile && <kbd aria-hidden="true">/</kbd>
            )}
          </label>

          <Button
            type="button"
            variant="outline"
            className={`library-filter-button${sheetFilterCount > 0 ? ' is-filtered' : ''}`}
            onClick={() => setFilterOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={filterOpen}
          >
            <ListFilter aria-hidden="true" />
            <span>Filter</span>
            {sheetFilterCount > 0 && (
              <span className="library-filter-badge" aria-label={`${sheetFilterCount} applied`}>
                {sheetFilterCount}
              </span>
            )}
          </Button>

          {!isMobile && (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" variant="ghost" size="sm" className="library-sort-button" />
                  }
                >
                  <ArrowDownUp aria-hidden="true" />
                  <span>{sortOption.label}</span>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {POLICY_SORT_OPTIONS.map((option) => (
                    <DropdownMenuItem key={option.value} onClick={() => updateSort(option.value)}>
                      <span className="library-sort-item-label">{option.label}</span>
                      {sort === option.value && <Check className="ml-auto size-4" aria-hidden="true" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>

              <PolicyViewSwitch value={displayView} onChange={updateDisplayView} />
            </>
          )}
        </div>
      </div>
      )}

      {showAppliedLine && !selecting && (
        <div className="library-applied" role="status" aria-live="polite">
          <span className="library-applied-count">
            {displayed.length} {countWord}
          </span>
          {selectedStatus && (
            <button
              type="button"
              className="library-applied-chip"
              onClick={() => updateStatus('')}
              aria-label={`Remove state filter ${stateLabel}`}
            >
              <span>{stateLabel}</span>
              <X aria-hidden="true" />
            </button>
          )}
          {selectedSeverities.map((severity) => (
            <button
              key={`severity-${severity}`}
              type="button"
              className="library-applied-chip"
              onClick={() => toggleMultiParam('severity', severity)}
              aria-label={`Remove severity filter ${severityLabel[severity]}`}
            >
              <span>{severityLabel[severity]} severity</span>
              <X aria-hidden="true" />
            </button>
          ))}
          {selectedLabels.map((label) => (
            <button
              key={`label-${label}`}
              type="button"
              className="library-applied-chip"
              onClick={() => toggleMultiParam('label', label)}
              aria-label={`Remove label filter ${label}`}
            >
              <span>{label}</span>
              <X aria-hidden="true" />
            </button>
          ))}
          {selectedAuthors.map((authorId) => {
            const label = authorById.get(authorId)?.name ?? 'Member'
            return (
              <button
                key={`author-${authorId}`}
                type="button"
                className="library-applied-chip"
                onClick={() => toggleMultiParam('author', authorId)}
                aria-label={`Remove author filter ${label}`}
              >
                <span>{label}</span>
                <X aria-hidden="true" />
              </button>
            )
          })}
          {query && (
            <button
              type="button"
              className="library-applied-chip"
              onClick={() => updateQuery('')}
              aria-label={`Remove search filter ${query}`}
            >
              <span>“{query}”</span>
              <X aria-hidden="true" />
            </button>
          )}
          {sort !== 'updated-desc' && (
            <span className="library-applied-sort">· {sortOption.appliedLabel}</span>
          )}
          {isFiltered && (
            <button type="button" className="library-applied-clear" onClick={clearAllFilters}>
              Clear all
            </button>
          )}
        </div>
      )}

      {isLoading && displayView === 'list' ? (
        <LoadingStatus className="policy-feed-skeleton" label="Loading policies">
          {[0, 1, 2, 3, 4].map((index) => (
            <div className="policy-entry-skeleton" key={index}>
              <Skeleton className="policy-entry-skeleton-title" />
              <Skeleton className="policy-entry-skeleton-excerpt" />
              <Skeleton className="policy-entry-skeleton-meta" />
            </div>
          ))}
        </LoadingStatus>
      ) : loadError && !policies.length ? (
        <StateView
          kind="error"
          size="page"
          title="We couldn’t load your policies"
          description={loadError || 'The server didn’t answer. Check your connection, then try again.'}
          action={onRetry ? { label: 'Try again', onClick: onRetry } : undefined}
        />
      ) : displayView === 'calendar' ? (
        <PolicySchedule
          isLoading={isLoading}
          variant="page"
          policies={filtered}
          onViewPolicies={() => updateDisplayView('list')}
        />
      ) : visible.length > 0 ? (
        <div
          ref={feedRef}
          className={`policy-feed${selecting ? ' is-selecting' : ''}`}
          role={selecting ? 'group' : 'feed'}
          aria-label={selecting ? 'Select policies' : undefined}
          aria-busy={selecting ? Boolean(bulkBusyAction) : 'false'}
        >
          {(() => {
            const groups = !selecting && tab === 'turn' && canReview
              ? groupTurnPolicies(visible, { reviewEnabled: reviewOn, canReview, now })
              : null
            if (groups) {
              return groups.map((group) => (
                <section key={group.key} className="policy-turn-group" aria-labelledby={`policy-turn-${group.key}`}>
                  <h2 id={`policy-turn-${group.key}`} className="policy-turn-group-title">
                    {group.title}
                    <span>{group.items.length}</span>
                  </h2>
                  {group.items.map((policy) => (
                    <PolicyEntry
                      key={policy.id}
                      policy={policy}
                      reviewEnabled={reviewOn}
                      showYourTurn={showYourTurnTab}
                      canReview={canReview}
                      canEdit={canEdit}
                      canDelete={canDelete}
                      canToggle={canToggle}
                      offline={offline}
                      pendingStatus={pendingStatusById?.[policy.id]}
                      isMobile={isMobile}
                      onOpen={onOpenPolicy}
                      onPreview={openPreview}
                      onEdit={onEdit}
                      onDuplicate={onDuplicate}
                      onDelete={onDelete}
                      onMore={(selected) => setActionsPolicyId(selected.id)}
                      onToggleStatus={handleToggleStatus}
                      selecting={false}
                      selected={false}
                      selectionDisabled={false}
                      onToggleSelect={toggleSelectPolicy}
                      now={now}
                    />
                  ))}
                </section>
              ))
            }
            return visible.map((policy) => (
              <PolicyEntry
                key={policy.id}
                policy={policy}
                reviewEnabled={reviewOn}
                showYourTurn={showYourTurnTab}
                canReview={canReview}
                canEdit={canEdit}
                canDelete={canDelete}
                canToggle={canToggle}
                offline={offline}
                pendingStatus={pendingStatusById?.[policy.id]}
                isMobile={isMobile}
                onOpen={onOpenPolicy}
                onPreview={openPreview}
                onEdit={onEdit}
                onDuplicate={onDuplicate}
                onDelete={onDelete}
                onMore={(selected) => setActionsPolicyId(selected.id)}
                onToggleStatus={handleToggleStatus}
                selecting={selecting}
                selected={selecting && selectedIdSet.has(policy.id)}
                selectionDisabled={Boolean(bulkBusyAction)}
                bulkError={selecting ? bulkErrorsById[policy.id] : undefined}
                onToggleSelect={toggleSelectPolicy}
                now={now}
              />
            ))
          })()}
          {hasMore && (
            <div ref={sentinelRef} className="policy-feed-more">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setVisibleCount((count) => Math.min(displayed.length, count + FEED_STEP))}
              >
                Show more ({displayed.length - visible.length} remaining)
              </Button>
            </div>
          )}
          {!hasMore && displayed.length > INITIAL_FEED_COUNT && (
            <p className="policy-feed-foot">
              Showing all {displayed.length} policies
            </p>
          )}
        </div>
      ) : isFiltered ? (
        <StateView
          kind="no-results"
          size="page"
          title={query ? `No policies match “${query}”` : 'No policies match these filters'}
          description="Try another search or filter, or clear the filters."
          action={{ label: 'Clear filters', onClick: clearAllFilters }}
        />
      ) : tab === 'turn' ? (
        <StateView
          kind="done"
          size="page"
          title="You’re all caught up"
          description={
            canReview
              ? 'Nothing is waiting for your approval, nothing needs to be read, and nothing ends in the next 14 days.'
              : 'There is nothing you need to read.'
          }
          action={{ label: 'See all policies', onClick: () => updateTab('all') }}
        />
      ) : canCreate ? (
        <StateView
          kind="empty"
          size="page"
          title="Write your first policy"
          description="A policy is a rule in plain words. Write it once, and your team and your tools can read it."
          action={{ label: 'New policy', icon: Plus, onClick: onCreate }}
          secondaryAction={
            onOpenStarters ? { label: 'Use a starter policy', onClick: onOpenStarters } : undefined
          }
        />
      ) : (
        <StateView
          kind="empty"
          size="page"
          title="No policies yet"
          description="Security admins and the owner add policies. You’ll see them here as soon as they do."
        />
      )}

      <PolicyFilterSheet
        open={filterOpen}
        onOpenChange={setFilterOpen}
        isMobile={isMobile}
        reviewEnabled={reviewOn}
        facets={facets}
        selectedStatus={selectedStatus}
        selectedLabels={selectedLabels}
        selectedAuthors={selectedAuthors}
        selectedSeverities={selectedSeverities}
        resultCount={filtered.length}
        onChangeStatus={updateStatus}
        onToggleLabel={(label) => toggleMultiParam('label', label)}
        onToggleAuthor={(authorId) => toggleMultiParam('author', authorId)}
        onToggleSeverity={(severity) => toggleMultiParam('severity', severity)}
        onClearAll={clearSheetFilters}
      />

      <PolicyActionsSheet
        policy={actionsPolicy}
        canEdit={canEdit}
        canDelete={canDelete}
        canToggle={canToggle}
        offline={offline}
        pendingStatus={actionsPolicy ? pendingStatusById?.[actionsPolicy.id] : undefined}
        now={now}
        onOpenChange={(open) => {
          if (!open) setActionsPolicyId(null)
        }}
        onPreview={openPreview}
        onEdit={onEdit}
        onDuplicate={onDuplicate}
        onDelete={onDelete}
        onToggleStatus={handleToggleStatus}
      />

      <PolicyPreviewSheet
        policyId={previewState?.policyId ?? null}
        anchorIndex={previewState?.anchorIndex ?? 0}
        policies={policies}
        displayed={displayed}
        isLoading={isLoading}
        isMobile={isMobile}
        canEdit={canEdit}
        canToggle={canToggle}
        offline={offline}
        pendingStatusById={pendingStatusById}
        now={now}
        onSelectPolicy={selectPreviewPolicy}
        onClose={closePreview}
        onOpenPolicy={onOpenPolicy}
        onEdit={onEdit}
        onToggleStatus={(policy, next) => handleToggleStatus(policy, next, { quiet: true })}
        onRefreshPolicies={onRefreshPolicies}
        getReturnFocusElement={getPreviewReturnFocusElement}
      />

      <PolicyBulkDialogs
        confirm={bulkConfirm}
        busy={bulkBusyAction !== null}
        unknownOutcome={bulkUnknown}
        now={now}
        onCloseConfirm={() => setBulkConfirm(null)}
        onConfirmAction={(action, targets) => void runBulkAction(action, targets)}
        onCloseUnknownOutcome={() => {
          setBulkUnknown(null)
          exitSelectMode({ restoreFocus: true })
        }}
      />
    </MainPage>
  )
}

function groupTurnPolicies(
  visible: Policy[],
  options: { reviewEnabled: boolean; canReview: boolean; now: Date },
) {
  const toApprove: Policy[] = []
  const toRead: Policy[] = []
  const endingSoon: Policy[] = []
  for (const policy of visible) {
    const reasons = getYourTurnReasons(policy, options)
    if (reasons.some((reason) => reason.kind === 'review')) toApprove.push(policy)
    else if (reasons.some((reason) => reason.kind === 'read')) toRead.push(policy)
    else endingSoon.push(policy)
  }
  const groups = [
    { key: 'approve', title: 'To approve', items: toApprove },
    { key: 'read', title: 'To read', items: toRead },
    { key: 'ending', title: 'Ending soon', items: endingSoon },
  ].filter((group) => group.items.length > 0)
  return groups.length > 1 ? groups : null
}

function viewKeyFromParams(params: URLSearchParams, canReview: boolean) {
  const tab: PolicyLibraryTab = canReview && params.get('tab') === 'turn' ? 'turn' : 'all'
  const query = params.get('q') ?? ''
  const status = params.get('status') ?? ''
  const labels = params.getAll('label')
  const authors = params.getAll('author')
  const severities = POLICY_SEVERITIES.filter((severity) => params.getAll('severity').includes(severity))
  const sort = parsePolicySort(params.get('sort'))
  return JSON.stringify([tab, query, status, labels, authors, severities, sort])
}

const DISPLAY_VIEWS: { value: DisplayView; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'calendar', label: 'Calendar' },
]

function PolicyViewSwitch({
  value,
  onChange,
}: {
  value: DisplayView
  onChange: (value: DisplayView) => void
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
      nextIndex = (index + 1) % DISPLAY_VIEWS.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      nextIndex = (index - 1 + DISPLAY_VIEWS.length) % DISPLAY_VIEWS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = DISPLAY_VIEWS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    onChange(DISPLAY_VIEWS[nextIndex].value)
    const radios = event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    radios?.[nextIndex]?.focus()
  }
  return (
    <div className="library-view-switch" role="radiogroup" aria-label="Policy view">
      {DISPLAY_VIEWS.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
