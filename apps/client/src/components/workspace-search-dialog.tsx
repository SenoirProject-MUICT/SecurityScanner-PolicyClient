import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion, useReducedMotion } from 'framer-motion'
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CircleCheck,
  CircleMinus,
  CircleX,
  CornerDownLeft,
  FileText,
  FolderGit2,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Hourglass,
  LayoutDashboard,
  LoaderCircle,
  Search,
  Settings,
  ShieldCheck,
  TriangleAlert,
  UserRound,
} from 'lucide-react'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { StateView } from '@/components/state-view/state-view'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { useFeature } from '@/libs/features/hooks'
import { useOwnershipOffer, usePlatformRole } from '@/libs/platform/hooks'
import { listPolicies } from '@/libs/policies'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { listRepositoryConnections } from '@/libs/repositories'
import { repositoryQueryKeys } from '@/libs/repositories/query-keys'
import { listWorkspaceMembers } from '@/libs/workspaces'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import {
  GROUP_EXPANDED_LIMIT,
  GROUP_PREVIEW_LIMIT,
  MAX_QUERY_LENGTH,
  SEARCH_GROUP_LABELS,
  SEARCH_GROUP_SINGULAR,
  SERVER_SEARCH_DEBOUNCE_MS,
  buildLocalSearchCandidates,
  clearWorkspaceRecentSearches,
  filterLocalItems,
  groupSearchItems,
  highlightSegments,
  isSafeInternalPath,
  mapPullRequestResult,
  mapReviewResult,
  normalizeServerQuery,
  readRecentSearches,
  recordRecentSearch,
  searchWorkspaceServer,
  shouldQueryServer,
  type SearchGroupId,
  type SearchIconKind,
  type SearchItem,
  type SearchPermissionContext,
} from '@/libs/search'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canManageMembers, canReviewScans } from '@/libs/workspaces/permissions'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

type ServerState = {
  key: string
  status: 'idle' | 'loading' | 'success' | 'error'
  errorMessage: string
  pullRequests: SearchItem[]
  reviews: SearchItem[]
}

type FlatRow =
  | { kind: 'item'; key: string; item: SearchItem; subtitle: string }
  | { kind: 'more'; key: string; group: SearchGroupId; count: number }

const EMPTY_SERVER: ServerState = {
  key: '',
  status: 'idle',
  errorMessage: '',
  pullRequests: [],
  reviews: [],
}

function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { name?: string; code?: string }
  return err.name === 'AbortError' || err.name === 'CanceledError' || err.code === 'ERR_CANCELED'
}

function ItemIcon({ item }: { item: Pick<SearchItem, 'icon' | 'policyLifecycle'> }) {
  switch (item.icon) {
    case 'policy':
      return <FileText aria-hidden="true" />
    case 'pullRequest':
      return <GitPullRequest aria-hidden="true" />
    case 'pullRequestMerged':
      return <GitMerge aria-hidden="true" />
    case 'pullRequestClosed':
      return <GitPullRequestClosed aria-hidden="true" />
    case 'review':
      return <ShieldCheck aria-hidden="true" />
    case 'repository':
      return <FolderGit2 aria-hidden="true" />
    case 'member':
      return <UserRound aria-hidden="true" />
    case 'overview':
      return <LayoutDashboard aria-hidden="true" />
    case 'settings':
      return <Settings aria-hidden="true" />
    case 'help':
      return <BookOpen aria-hidden="true" />
    case 'page':
      return <FileText aria-hidden="true" />
  }
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = highlightSegments(text, query)
  return (
    <>
      {segments.map((segment, index) => (
        segment.match ? <mark key={index}>{segment.text}</mark> : <span key={index}>{segment.text}</span>
      ))}
    </>
  )
}

export function WorkspaceSearchDialog({
  open,
  onOpenChange,
  returnFocusRef,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocusRef: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role } = useWorkspaceRole()
  const { isPlatformOwner } = usePlatformRole(open)
  const ownershipOffer = useOwnershipOffer()
  const draftWithAiEnabled = useFeature('draftWithAi')
  const shouldReduceMotion = useReducedMotion()

  const inputRef = useRef<HTMLInputElement>(null)
  const listboxId = useId()
  const headingBaseId = useId()

  const [dialogOpen, setDialogOpen] = useState(open)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [expandedGroups, setExpandedGroups] = useState<Set<SearchGroupId>>(() => new Set())
  const [serverState, setServerState] = useState<ServerState>(EMPTY_SERVER)
  const [retryState, setRetryState] = useState<{ key: string; count: number }>({ key: '', count: 0 })
  const [recentVersion, setRecentVersion] = useState(0)

  const duration = shouldReduceMotion ? 0.12 : 0.22
  const transition = { duration, ease: [0.23, 1, 0.32, 1] as const }
  const isMac = isMacPlatform()
  const canSeeReviews = canReviewScans(role)
  const canSeeMembers = canManageMembers(role)

  // Load allowed lists with the app's existing queries while the dialog is open.
  const policiesQuery = useQuery({
    queryKey: policyQueryKeys.list(workspaceId),
    queryFn: () => listPolicies(workspaceId),
    enabled: open && Boolean(workspaceId),
    staleTime: 30_000,
    retry: false,
  })
  const repositoriesQuery = useQuery({
    queryKey: repositoryQueryKeys.connections(workspaceId),
    queryFn: () => listRepositoryConnections(workspaceId),
    enabled: open && Boolean(workspaceId),
    staleTime: 30_000,
    retry: false,
  })
  const membersQuery = useQuery({
    queryKey: workspaceQueryKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
    enabled: open && Boolean(workspaceId) && canSeeMembers,
    staleTime: 30_000,
    retry: false,
  })

  const permissions = useMemo<SearchPermissionContext>(() => ({
    role,
    isPlatformOwner,
    hasOwnershipOffer: Boolean(ownershipOffer.data) && !isPlatformOwner,
    draftWithAiEnabled,
  }), [role, isPlatformOwner, ownershipOffer.data, draftWithAiEnabled])

  // Sync dialog mount/unmount with parent open state and reset query when closed.
  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDialogOpen(true)
      setRecentVersion((version) => version + 1)
    } else {
      setQuery('')
      setActiveIndex(0)
      setExpandedGroups(new Set())
      setServerState(EMPTY_SERVER)
    }
  }, [open])

  // Focus input each time the dialog opens.
  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [open])

  const trimmedQuery = normalizeServerQuery(query)
  const wantsServer = open && Boolean(workspaceId) && shouldQueryServer(trimmedQuery)
  const requestKey = wantsServer ? `${workspaceId}\0${trimmedQuery}` : ''
  const retryCount = retryState.key === requestKey ? retryState.count : 0

  useEffect(() => {
    if (!wantsServer || !requestKey) {
      return
    }

    const controller = new AbortController()
    let active = true
    const delay = retryCount > 0 ? 0 : SERVER_SEARCH_DEBOUNCE_MS

    const timer = window.setTimeout(() => {
      searchWorkspaceServer(workspaceId, trimmedQuery, controller.signal)
        .then((data) => {
          if (!active || controller.signal.aborted) return
          setServerState({
            key: requestKey,
            status: 'success',
            errorMessage: '',
            pullRequests: data.pull_requests.map(mapPullRequestResult),
            reviews: canSeeReviews ? data.reviews.map(mapReviewResult) : [],
          })
        })
        .catch((error: unknown) => {
          if (!active || controller.signal.aborted || isAbortError(error)) return
          const isRateLimited = error instanceof ApiError && error.status === HttpStatus.TooManyRequests
          const message = isRateLimited
            ? 'Too many searches right now. Try again in a moment.'
            : canSeeReviews
              ? 'Pull requests and reviews could not be searched.'
              : 'Pull requests could not be searched.'
          setServerState({
            key: requestKey,
            status: 'error',
            errorMessage: message,
            pullRequests: [],
            reviews: [],
          })
        })
    }, delay)

    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [wantsServer, requestKey, workspaceId, trimmedQuery, canSeeReviews, retryCount])

  // Derive active server status strictly from the matching requestKey so stale data never renders.
  const currentServer: ServerState = useMemo(() => {
    if (!wantsServer) return EMPTY_SERVER
    if (serverState.key === requestKey) return serverState
    return {
      key: requestKey,
      status: 'loading',
      errorMessage: '',
      pullRequests: [],
      reviews: [],
    }
  }, [wantsServer, requestKey, serverState])

  // Build local candidates from the loaded existing queries plus static pages/settings/help.
  const localCandidates = useMemo(() => {
    if (!open || !workspaceId) return []
    return buildLocalSearchCandidates(queryClient, workspaceId, permissions, {
      policies: policiesQuery.data,
      connections: repositoriesQuery.data,
      members: canSeeMembers ? membersQuery.data?.members : undefined,
    })
  }, [open, queryClient, workspaceId, permissions, policiesQuery.data, repositoriesQuery.data, canSeeMembers, membersQuery.data])

  const recentItems = useMemo(() => {
    if (!open || !user?.id || !workspaceId) return []
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    recentVersion
    return readRecentSearches(getStorage(), user.id, workspaceId, permissions)
  }, [open, user?.id, workspaceId, permissions, recentVersion])

  const groupedResults = useMemo(() => {
    if (!trimmedQuery) return []
    const localHits = filterLocalItems(localCandidates, trimmedQuery)
    const serverHits = currentServer.status === 'success'
      ? [...currentServer.pullRequests, ...(canSeeReviews ? currentServer.reviews : [])]
      : []
    return groupSearchItems([...localHits, ...serverHits])
  }, [trimmedQuery, localCandidates, currentServer, canSeeReviews])

  // Flatten visible selectable rows in exact display order for keyboard navigation.
  const flatRows = useMemo<FlatRow[]>(() => {
    if (!trimmedQuery) {
      return recentItems.map((item) => {
        const singular = SEARCH_GROUP_SINGULAR[item.group]
        const subtitle = item.subtitle ? `${singular} · ${item.subtitle}` : singular
        return { kind: 'item', key: `recent:${item.id}`, item, subtitle }
      })
    }
    const rows: FlatRow[] = []
    for (const section of groupedResults) {
      const limit = expandedGroups.has(section.group) ? GROUP_EXPANDED_LIMIT : GROUP_PREVIEW_LIMIT
      const visible = section.items.slice(0, limit)
      for (const item of visible) {
        rows.push({ kind: 'item', key: item.id, item, subtitle: item.subtitle })
      }
      const remaining = Math.min(section.items.length, GROUP_EXPANDED_LIMIT) - visible.length
      if (remaining > 0) {
        rows.push({ kind: 'more', key: `more:${section.group}`, group: section.group, count: remaining })
      }
    }
    return rows
  }, [trimmedQuery, recentItems, groupedResults, expandedGroups])

  const safeActiveIndex = flatRows.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), flatRows.length - 1)
  const activeRow = safeActiveIndex >= 0 ? flatRows[safeActiveIndex] : null
  const activeOptionId = activeRow ? `${listboxId}-opt-${safeActiveIndex}` : undefined

  const totalResultCount = useMemo(
    () => groupedResults.reduce((sum, group) => sum + Math.min(group.items.length, GROUP_EXPANDED_LIMIT), 0),
    [groupedResults],
  )

  const hasMoreResults = useMemo(
    () => groupedResults.some((group) => {
      const limit = expandedGroups.has(group.group) ? GROUP_EXPANDED_LIMIT : GROUP_PREVIEW_LIMIT
      return Math.min(group.items.length, GROUP_EXPANDED_LIMIT) > limit
    }),
    [groupedResults, expandedGroups],
  )

  useEffect(() => {
    if (!activeOptionId) return
    document.getElementById(activeOptionId)?.scrollIntoView({ block: 'nearest' })
  }, [activeOptionId])

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) setDialogOpen(true)
    onOpenChange(nextOpen)
    if (!nextOpen) {
      setQuery('')
      setActiveIndex(0)
      setExpandedGroups(new Set())
      setServerState(EMPTY_SERVER)
    }
  }

  function resolveDestination(to: string): string | null {
    if (!isSafeInternalPath(to)) return null
    if (to.startsWith('?')) {
      const merged = new URLSearchParams(location.search)
      const incoming = new URLSearchParams(to.slice(1))
      for (const [key, value] of incoming.entries()) merged.set(key, value)
      const queryText = merged.toString()
      return `${location.pathname}${queryText ? `?${queryText}` : ''}${location.hash}`
    }
    if (to.startsWith('/help')) return to
    return withWorkspaceId(to, workspaceId)
  }

  function openItem(item: SearchItem, inNewTab = false) {
    const href = resolveDestination(item.to)
    if (!href) return
    if (user?.id && workspaceId) {
      recordRecentSearch(getStorage(), user.id, workspaceId, {
        id: item.id,
        group: item.group,
        title: item.title,
        subtitle: item.subtitle,
        to: item.to,
        icon: item.icon,
        ...(item.statusLabel !== undefined ? { statusLabel: item.statusLabel } : {}),
        ...(item.statusTone !== undefined ? { statusTone: item.statusTone } : {}),
        ...(item.policyLifecycle !== undefined ? { policyLifecycle: item.policyLifecycle } : {}),
        ...(item.requiredPermission !== undefined ? { requiredPermission: item.requiredPermission } : {}),
      })
      setRecentVersion((version) => version + 1)
    }
    if (inNewTab) {
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    handleOpenChange(false)
    navigate(href)
  }

  function expandGroup(group: SearchGroupId) {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      next.add(group)
      return next
    })
  }

  function clearRecents() {
    if (!user?.id || !workspaceId) return
    clearWorkspaceRecentSearches(getStorage(), user.id, workspaceId)
    setRecentVersion((version) => version + 1)
    setActiveIndex(0)
    inputRef.current?.focus()
  }

  function retryFailedLocalQueries() {
    if (policiesQuery.isError) void policiesQuery.refetch()
    if (repositoriesQuery.isError) void repositoriesQuery.refetch()
    if (canSeeMembers && membersQuery.isError) void membersQuery.refetch()
    inputRef.current?.focus()
  }

  function retryServerSearch() {
    if (!requestKey) return
    setServerState(EMPTY_SERVER)
    setRetryState((prev) => ({ key: requestKey, count: prev.key === requestKey ? prev.count + 1 : 1 }))
    inputRef.current?.focus()
  }

  function handleQueryChange(nextValue: string) {
    setQuery(nextValue)
    setActiveIndex(0)
    setExpandedGroups(new Set())
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      if (query.length > 0) {
        event.preventDefault()
        event.stopPropagation()
        handleQueryChange('')
      }
      return
    }
    if (event.key === 'ArrowDown') {
      if (flatRows.length === 0) return
      event.preventDefault()
      setActiveIndex((current) => (current + 1) % flatRows.length)
      return
    }
    if (event.key === 'ArrowUp') {
      if (flatRows.length === 0) return
      event.preventDefault()
      setActiveIndex((current) => (current - 1 + flatRows.length) % flatRows.length)
      return
    }
    if (event.key === 'Enter' && activeRow) {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      event.preventDefault()
      if (activeRow.kind === 'more') expandGroup(activeRow.group)
      else openItem(activeRow.item, event.metaKey || event.ctrlKey)
    }
  }

  const localLoading = open && Boolean(workspaceId) && (
    policiesQuery.isPending
    || repositoriesQuery.isPending
    || (canSeeMembers && membersQuery.isPending)
  )
  const failedLocalNames = [
    ...(policiesQuery.isError ? ['policies'] : []),
    ...(repositoriesQuery.isError ? ['repositories'] : []),
    ...(canSeeMembers && membersQuery.isError ? ['members'] : []),
  ]
  const localFailed = failedLocalNames.length > 0
  const localErrorMessage = failedLocalNames.length === 1
    ? `${failedLocalNames[0][0].toUpperCase()}${failedLocalNames[0].slice(1)} could not be searched.`
    : failedLocalNames.length === 2
      ? `${failedLocalNames[0][0].toUpperCase()}${failedLocalNames[0].slice(1)} and ${failedLocalNames[1]} could not be searched.`
      : failedLocalNames.length > 2
        ? `${failedLocalNames[0][0].toUpperCase()}${failedLocalNames[0].slice(1)}, ${failedLocalNames[1]} and ${failedLocalNames[2]} could not be searched.`
        : ''
  const isStillSearching = currentServer.status === 'loading' || localLoading
  const loadingHeading = localLoading
    ? 'More results'
    : canSeeReviews
      ? 'Pull requests and security reviews'
      : 'Pull requests'

  const hasListbox = (!trimmedQuery && recentItems.length > 0) || (Boolean(trimmedQuery) && groupedResults.length > 0)

  const showNoResults = Boolean(trimmedQuery)
    && groupedResults.length === 0
    && !isStillSearching
    && currentServer.status !== 'error'
    && !localFailed

  const countLabel = `${totalResultCount} ${totalResultCount === 1 ? 'result' : 'results'}`
  const moreHint = hasMoreResults ? '. Show more available.' : ''
  const liveAnnouncement = !trimmedQuery
    ? recentItems.length > 0
      ? `${recentItems.length} recent ${recentItems.length === 1 ? 'item' : 'items'}`
      : ''
    : showNoResults
      ? `Nothing matches “${trimmedQuery}”`
      : isStillSearching
        ? `${countLabel}. Searching ${loadingHeading.toLowerCase()}.`
        : `${countLabel}${moreHint}`

  const rowIndexByKey = useMemo(() => {
    const map = new Map<string, number>()
    flatRows.forEach((row, index) => map.set(row.key, index))
    return map
  }, [flatRows])

  return (
    <DialogPrimitive.Root open={dialogOpen} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className="workspace-search-overlay"
          render={
            <motion.div
              initial={{ opacity: 0 }}
              animate={open ? { opacity: 1 } : { opacity: 0 }}
              transition={transition}
            />
          }
        />
        <DialogPrimitive.Popup
          className="workspace-search-dialog"
          finalFocus={returnFocusRef}
          initialFocus={inputRef}
          render={
            <motion.div
              initial={{ opacity: 0, transform: shouldReduceMotion ? 'translateY(0px) scale(1)' : 'translateY(8px) scale(0.985)' }}
              animate={open
                ? { opacity: 1, transform: 'translateY(0px) scale(1)' }
                : { opacity: 0, transform: shouldReduceMotion ? 'translateY(0px) scale(1)' : 'translateY(5px) scale(0.99)' }}
              transition={transition}
              onAnimationComplete={() => { if (!open) setDialogOpen(false) }}
            />
          }
        >
          <DialogPrimitive.Title className="sr-only">Search Zentra</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {canSeeReviews
              ? 'Find policies, pull requests, reviews, repositories, settings and help.'
              : 'Find policies, pull requests, repositories, settings and help.'}
          </DialogPrimitive.Description>

          <div className="workspace-search-field">
            <Search aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => handleQueryChange(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Search Zentra"
              aria-label="Search Zentra"
              role="combobox"
              aria-expanded={hasListbox}
              aria-autocomplete="list"
              aria-controls={hasListbox ? listboxId : undefined}
              aria-activedescendant={hasListbox ? activeOptionId : undefined}
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_QUERY_LENGTH}
            />
            <kbd aria-hidden="true">Esc</kbd>
            <button
              type="button"
              className="workspace-search-cancel"
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </button>
          </div>

          <ScrollArea
            className="workspace-search-scroll"
            viewportClassName="workspace-search-viewport"
            viewportProps={{ tabIndex: 0, role: 'region', 'aria-label': 'Search results' }}
          >
            <div className="workspace-search-results">
              {!trimmedQuery ? (
                recentItems.length === 0 ? (
                  <div className="workspace-search-first">
                    <p>
                      {canSeeReviews
                        ? 'Find policies, pull requests, reviews, repositories, settings and help.'
                        : 'Find policies, pull requests, repositories, settings and help.'}
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="workspace-search-section-head">
                      <span id={`${headingBaseId}-recent`}>Opened lately</span>
                      <button type="button" className="workspace-search-link" onClick={clearRecents}>
                        Clear
                      </button>
                    </div>
                    <div id={listboxId} role="listbox" aria-labelledby={`${headingBaseId}-recent`}>
                      {flatRows.map((row, index) => {
                        if (row.kind !== 'item') return null
                        const active = index === safeActiveIndex
                        return (
                          <button
                            key={row.key}
                            id={`${listboxId}-opt-${index}`}
                            type="button"
                            role="option"
                            aria-selected={active}
                            tabIndex={-1}
                            className={`workspace-search-item${active ? ' is-active' : ''}`}
                            onMouseMove={() => setActiveIndex(index)}
                            onClick={(event) => openItem(row.item, event.metaKey || event.ctrlKey)}
                          >
                            <span className="workspace-search-item-icon"><ItemIcon item={row.item} /></span>
                            <span className="workspace-search-item-copy">
                              <strong>{row.item.title}</strong>
                              <small>{row.subtitle}</small>
                            </span>
                            <StatusChip item={row.item} />
                          </button>
                        )
                      })}
                    </div>
                  </>
                )
              ) : showNoResults ? (
                <div className="workspace-search-empty">
                  <StateView
                    kind="no-results"
                    size="section"
                    title={`Nothing matches “${trimmedQuery}”`}
                    description="Try fewer words, or a number like #214."
                  />
                </div>
              ) : (
                <>
                  {groupedResults.length > 0 && (
                    <div id={listboxId} role="listbox" aria-label="Results">
                      {groupedResults.map((section) => {
                        const headingId = `${headingBaseId}-${section.group}`
                        const limit = expandedGroups.has(section.group) ? GROUP_EXPANDED_LIMIT : GROUP_PREVIEW_LIMIT
                        const visible = section.items.slice(0, limit)
                        const remaining = Math.min(section.items.length, GROUP_EXPANDED_LIMIT) - visible.length
                        const moreKey = `more:${section.group}`
                        const moreIndex = rowIndexByKey.get(moreKey)

                        return (
                          <div key={section.group} role="group" aria-labelledby={headingId}>
                            <div id={headingId} className="workspace-search-heading" role="presentation">
                              {SEARCH_GROUP_LABELS[section.group]}
                            </div>
                            {visible.map((item) => {
                              const index = rowIndexByKey.get(item.id) ?? -1
                              const active = index === safeActiveIndex
                              return (
                                <button
                                  key={item.id}
                                  id={`${listboxId}-opt-${index}`}
                                  type="button"
                                  role="option"
                                  aria-selected={active}
                                  tabIndex={-1}
                                  className={`workspace-search-item${active ? ' is-active' : ''}`}
                                  onMouseMove={() => setActiveIndex(index)}
                                  onClick={(event) => openItem(item, event.metaKey || event.ctrlKey)}
                                >
                                  <span className="workspace-search-item-icon"><ItemIcon item={item} /></span>
                                  <span className="workspace-search-item-copy">
                                    <strong><HighlightedText text={item.title} query={trimmedQuery} /></strong>
                                    {item.subtitle && <small><HighlightedText text={item.subtitle} query={trimmedQuery} /></small>}
                                  </span>
                                  <StatusChip item={item} />
                                </button>
                              )
                            })}
                            {remaining > 0 && moreIndex !== undefined && (
                              <button
                                id={`${listboxId}-opt-${moreIndex}`}
                                type="button"
                                role="option"
                                aria-selected={moreIndex === safeActiveIndex}
                                tabIndex={-1}
                                className={`workspace-search-item workspace-search-more${moreIndex === safeActiveIndex ? ' is-active' : ''}`}
                                onMouseMove={() => setActiveIndex(moreIndex)}
                                onClick={() => expandGroup(section.group)}
                              >
                                <span aria-hidden="true" />
                                <span className="workspace-search-item-copy">Show {remaining} more</span>
                                <span aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {isStillSearching && (
                    <div className="workspace-search-server-status">
                      <div className="workspace-search-heading">
                        {loadingHeading}
                      </div>
                      <div role="status" className="workspace-search-skeletons">
                        <span className="workspace-search-skeleton" style={{ width: '62%', height: 16 }} />
                        <span className="workspace-search-skeleton" style={{ width: '38%', height: 12 }} />
                        <span className="workspace-search-skeleton" style={{ width: '54%', height: 16, marginTop: 10 }} />
                        <span className="workspace-search-skeleton" style={{ width: '30%', height: 12 }} />
                        <span className="sr-only">Searching</span>
                      </div>
                    </div>
                  )}

                  {localFailed && (
                    <p className="workspace-search-error" role="alert">
                      <span>{localErrorMessage}</span>{' '}
                      <button type="button" className="workspace-search-link workspace-search-retry" onClick={retryFailedLocalQueries}>
                        Try again
                      </button>
                    </p>
                  )}

                  {currentServer.status === 'error' && (
                    <p className="workspace-search-error" role="alert">
                      <span>{currentServer.errorMessage}</span>{' '}
                      <button type="button" className="workspace-search-link workspace-search-retry" onClick={retryServerSearch}>
                        Try again
                      </button>
                    </p>
                  )}
                </>
              )}
            </div>
          </ScrollArea>

          <div className="workspace-search-footer">
            <span><kbd><ArrowUp aria-hidden="true" /></kbd><kbd><ArrowDown aria-hidden="true" /></kbd> to move</span>
            <span><kbd><CornerDownLeft aria-hidden="true" /></kbd> to open</span>
            <span><kbd>{isMac ? '⌘' : 'Ctrl'}</kbd><kbd><CornerDownLeft aria-hidden="true" /></kbd> to open in a new tab</span>
            <span className="workspace-search-count" aria-hidden="true">
              {trimmedQuery && totalResultCount > 0 ? `${totalResultCount} ${totalResultCount === 1 ? 'result' : 'results'}` : ''}
            </span>
          </div>
          <span aria-live="polite" role="status" className="sr-only">
            {liveAnnouncement}
          </span>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function StatusChip({ item }: { item: Pick<SearchItem, 'group' | 'statusLabel' | 'statusTone' | 'policyLifecycle'> }) {
  if (!item.statusLabel) return <span aria-hidden="true" />
  if (item.policyLifecycle) {
    return (
      <span className={`workspace-search-status tone-${item.statusTone ?? 'muted'}`}>
        <PolicyStatusMark status={item.policyLifecycle} />
        <span>{item.statusLabel}</span>
      </span>
    )
  }
  return (
    <span className={`workspace-search-status tone-${item.statusTone ?? 'muted'}`}>
      <StatusIcon item={item} />
      <span>{item.statusLabel}</span>
    </span>
  )
}

function StatusIcon({ item }: { item: Pick<SearchItem, 'group' | 'statusLabel' | 'statusTone'> }) {
  if (item.group === 'pullRequests') {
    if (item.statusTone === 'merged') return <GitMerge className="workspace-search-status-icon" aria-hidden="true" />
    if (item.statusTone === 'closed') return <GitPullRequestClosed className="workspace-search-status-icon" aria-hidden="true" />
    if (item.statusLabel === 'Draft') return <GitPullRequestDraft className="workspace-search-status-icon" aria-hidden="true" />
    return <GitPullRequest className="workspace-search-status-icon" aria-hidden="true" />
  }
  if (item.group === 'reviews') {
    if (item.statusTone === 'ok') return <CircleCheck className="workspace-search-status-icon" aria-hidden="true" />
    if (item.statusTone === 'bad') return <CircleX className="workspace-search-status-icon" aria-hidden="true" />
    if (item.statusTone === 'warn') return <Hourglass className="workspace-search-status-icon" aria-hidden="true" />
    return item.statusLabel === 'Replaced'
      ? <CircleMinus className="workspace-search-status-icon" aria-hidden="true" />
      : <CircleCheck className="workspace-search-status-icon" aria-hidden="true" />
  }
  if (item.group === 'repositories') {
    if (item.statusTone === 'warn') return <TriangleAlert className="workspace-search-status-icon" aria-hidden="true" />
    if (item.statusLabel === 'Syncing') return <LoaderCircle className="workspace-search-status-icon" aria-hidden="true" />
  }
  return null
}

export type { SearchIconKind }
