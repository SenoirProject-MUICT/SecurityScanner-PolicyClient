import { useMemo, useState } from 'react'
import { ChevronDown, Clock, Plus, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { KeyIllustration } from '@/components/illustrations/key-illustration'
import { KeyHistoryIllustration } from '@/components/illustrations/key-history-illustration'
import { BRAND } from '@/constants/brand'
import {
  filterApiKeys,
  formatClockTime,
  getApiKeyCounts,
  sortApiKeys,
  type ApiKeySort,
  type ApiKeyTab,
} from '@/libs/api-keys/describe'
import { useApiKeys, useCreateApiKeyRequest, useRevokeApiKey } from '@/libs/api-keys/hooks'
import { API_KEY_MAX_ACTIVE, API_KEY_SEARCH_THRESHOLD, type ApiKey } from '@/libs/api-keys/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useWorkspaceMembers, useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { canManageApiKeys } from '@/libs/workspaces/permissions'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { ApiKeyCreateDialog } from './api-key-create-dialog'
import { ApiKeyEntry } from './api-key-entry'
import { ApiKeyQuickStartSheet } from './api-key-quick-start-sheet'
import { ApiKeyRevokeDialog } from './api-key-revoke-dialog'
import './api-keys.css'

const SORT_LABELS: Record<ApiKeySort, string> = {
  'expires-soonest': 'Expires soonest',
  'last-used': 'Last used',
  newest: 'Newest first',
  name: 'Name',
}

const CAP_REASON = 'This workspace holds 25 active keys. Revoke a key you no longer use first.'

export function ApiKeysPage() {
  const isMobile = useIsMobile()
  const navigate = useWorkspaceNavigate()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { workspaces } = useWorkspaces()
  const { role, isLoading: roleLoading } = useWorkspaceRole()
  const roleAllowed = canManageApiKeys(role)
  const workspaceName = workspaces.find((w) => w.id === workspaceId)?.name ?? 'this workspace'

  const [forcedNoAccess, setForcedNoAccess] = useState(false)
  const hasAccess = roleAllowed && !forcedNoAccess

  // Role check happens BEFORE fetching the list so reviewers never trigger GET /api-keys.
  const {
    keys,
    hasLoaded,
    dataUpdatedAt,
    isLoading,
    error,
    accessDenied,
    refetch,
  } = useApiKeys(workspaceId, { enabled: !roleLoading && hasAccess })

  const createRequest = useCreateApiKeyRequest(workspaceId)
  const revokeMutation = useRevokeApiKey(workspaceId)
  const { members } = useWorkspaceMembers()

  const [tab, setTab] = useState<ApiKeyTab>('active')
  const [sort, setSort] = useState<ApiKeySort>('expires-soonest')
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createNonce, setCreateNonce] = useState(0)
  const [replacingKey, setReplacingKey] = useState<ApiKey | null>(null)
  const [revokingKey, setRevokingKey] = useState<ApiKey | null>(null)
  const [quickStartOpen, setQuickStartOpen] = useState(false)
  const [newKeyIds, setNewKeyIds] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingCreatedToast, setPendingCreatedToast] = useState<string | null>(null)
  const [initialNowMs] = useState(() => Date.now())
  const now = useMemo(() => new Date(dataUpdatedAt > 0 ? dataUpdatedAt : initialNowMs), [dataUpdatedAt, initialNowMs])

  const memberNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const member of members) {
      if (member.userId) map.set(member.userId, member.name)
    }
    return map
  }, [members])

  const counts = useMemo(() => getApiKeyCounts(keys, now), [keys, now])
  const effectiveSort: ApiKeySort = tab === 'history' && sort === 'expires-soonest' ? 'newest' : sort
  const visibleKeys = useMemo(
    () => sortApiKeys(filterApiKeys(keys, tab, query, now), effectiveSort, newKeyIds),
    [keys, tab, query, now, effectiveSort, newKeyIds],
  )

  const atCap = hasLoaded && counts.active >= API_KEY_MAX_ACTIVE
  const showSearch = hasLoaded && keys.length > API_KEY_SEARCH_THRESHOLD
  const isEmptyWorkspace = hasLoaded && keys.length === 0
  const sessionScopeKey = `${user?.id ?? ''}:${workspaceId}:${hasAccess && !accessDenied ? 'ok' : 'no'}`

  function handleTabChange(next: ApiKeyTab) {
    setTab(next)
    if (next === 'history') setSort('newest')
    else if (sort === 'newest') setSort('expires-soonest')
  }

  function openCreate(replacing: ApiKey | null = null) {
    if (atCap || !hasLoaded) return
    setReplacingKey(replacing)
    setCreateNonce((n) => n + 1)
    setCreateOpen(true)
  }

  function handleForbidden() {
    setForcedNoAccess(true)
    setCreateOpen(false)
    setReplacingKey(null)
    setRevokingKey(null)
    setPendingCreatedToast(null)
  }

  function handleCreatedMetadata(key: ApiKey, replaced: ApiKey | null) {
    setNewKeyIds((prev) => new Set(prev).add(key.id))
    setPendingCreatedToast(
      replaced
        ? `Created ‘${key.name}’. Revoke the old one when your tool uses the new key.`
        : `Created ‘${key.name}’.`,
    )
  }

  function handleCreateDialogClose() {
    setCreateOpen(false)
    setReplacingKey(null)
    if (pendingCreatedToast) {
      toast.success(pendingCreatedToast)
      setPendingCreatedToast(null)
    }
  }

  async function handleRefreshKeys() {
    const result = await refetch()
    return result.data
  }

  // No access (reviewer or 403 revoked access mid-session).
  if (!roleLoading && (!hasAccess || accessDenied)) {
    return (
      <div className="api-keys-page">
        <StateView
          kind="no-access"
          headingLevel={1}
          title="You can’t open API keys in this workspace"
          description="Only the workspace owner and security admins can see and manage its keys."
          action={{ label: 'Back to policies', onClick: () => navigate('/policies') }}
        />
      </div>
    )
  }

  const createButtonDisabled = !hasLoaded || atCap
  const createButton = (
    <Button
      type="button"
      size={isMobile ? 'sm' : 'default'}
      disabled={createButtonDisabled}
      aria-label="Create API key"
      onClick={() => openCreate(null)}
    >
      <Plus data-icon="inline-start" aria-hidden="true" />
      {isMobile ? 'Create' : 'Create API key'}
    </Button>
  )

  return (
    <div className="api-keys-page">
      <header className="api-keys-header">
        <div className="api-keys-heading">
          <h1>API keys</h1>
          <p>
            Keys let tools outside {BRAND.name} read this workspace’s active policies. Each key is{' '}
            <span className="whitespace-nowrap">read-only.</span>{' '}
            <button type="button" className="api-keys-link whitespace-nowrap" onClick={() => setQuickStartOpen(true)}>
              How to use a key
            </button>
          </p>
        </div>
        <div className="api-keys-header-actions">
          <span className={`api-keys-capacity${atCap ? ' is-full' : ''}`}>
            <strong>{hasLoaded ? counts.active : '—'}</strong> of {API_KEY_MAX_ACTIVE} active keys
          </span>
          {!isEmptyWorkspace && (
            atCap ? (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                  {createButton}
                </TooltipTrigger>
                <TooltipContent>{CAP_REASON}</TooltipContent>
              </Tooltip>
            ) : createButton
          )}
        </div>
      </header>

      {atCap && (
        <p className="api-keys-limit-line">
          <Clock aria-hidden="true" />
          <span>
            This workspace holds the most active keys it can. Revoke a key you no longer use, or wait for one to expire, before creating or replacing one.
            {counts.stale > 0 && (
              <>
                {' '}
                <button type="button" className="api-keys-link whitespace-nowrap" onClick={() => handleTabChange('stale')}>
                  Show the {counts.stale} not used in 90 days
                </button>
              </>
            )}
          </span>
        </p>
      )}

      {hasLoaded && error && (
        <div className="api-keys-notice-wrap">
          <StateNotice
            kind="error"
            message={`Couldn’t refresh. You’re seeing the list from ${formatClockTime(dataUpdatedAt)}.`}
            action={{ label: 'Try again', onClick: () => void refetch() }}
          />
        </div>
      )}

      {roleLoading || isLoading ? (
        <LoadingStatus label="Loading API keys" className="api-keys-skeleton-list">
          {[0, 1, 2].map((index) => (
            <div className="api-keys-skeleton-item" key={index}>
              <Skeleton className="h-4 w-56" />
              <Skeleton className="h-3 w-36" />
              <Skeleton className="h-3 w-80 max-w-full" />
            </div>
          ))}
        </LoadingStatus>
      ) : !hasLoaded && error ? (
        <StateView
          kind="error"
          title="We couldn’t load your API keys"
          description="The server didn’t answer. Your keys still work. Check your connection, then try again."
          action={{ label: 'Try again', icon: RefreshCw, onClick: () => void refetch() }}
        />
      ) : isEmptyWorkspace ? (
        <StateView
          kind="empty"
          illustration={<KeyIllustration />}
          title="No API keys yet"
          description={`A key lets a tool outside ${BRAND.name}, like a CI job, read this workspace’s active policies. It can’t change anything.`}
          action={{ label: 'Create API key', icon: Plus, onClick: () => openCreate(null) }}
          secondaryAction={{ label: 'How keys work', onClick: () => setQuickStartOpen(true) }}
        />
      ) : (
        <>
          <div className="api-keys-bar">
            <div className="api-keys-tabs" role="tablist" aria-label="API key status">
              <button
                type="button"
                role="tab"
                className="api-keys-tab"
                aria-selected={tab === 'active'}
                onClick={() => handleTabChange('active')}
              >
                <span>Active</span>
                <span className="api-keys-tab-count">{counts.active}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="api-keys-tab"
                aria-selected={tab === 'stale'}
                onClick={() => handleTabChange('stale')}
              >
                <span>Not used in 90 days</span>
                <span className={`api-keys-tab-count${counts.stale > 0 ? ' is-warn' : ''}`}>{counts.stale}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="api-keys-tab"
                aria-selected={tab === 'history'}
                onClick={() => handleTabChange('history')}
              >
                <span>{isMobile ? 'History' : 'Revoked and expired'}</span>
                <span className="api-keys-tab-count">{counts.history}</span>
              </button>
            </div>

            <div className="api-keys-tools">
              {showSearch && (
                <label className="api-keys-search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="Find a key"
                    placeholder="Find a key"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className="api-keys-search-clear"
                      aria-label="Clear search"
                      onClick={() => setQuery('')}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </label>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" variant="outline" size="sm" className="h-[34px] gap-1.5">
                      <span>{SORT_LABELS[effectiveSort]}</span>
                      <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuRadioGroup value={effectiveSort} onValueChange={(value) => setSort(value as ApiKeySort)}>
                    <DropdownMenuRadioItem value="expires-soonest" closeOnClick>Expires soonest</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="last-used" closeOnClick>Last used</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="newest" closeOnClick>Newest first</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="name" closeOnClick>Name</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {query.trim() && visibleKeys.length === 0 ? (
            <p className="api-keys-empty-search" role="status">
              No {tab === 'history' ? 'revoked or expired' : tab === 'stale' ? 'stale' : 'active'} keys match “{query.trim()}”.{' '}
              {tab !== 'history' && (
                <button type="button" className="api-keys-link" onClick={() => handleTabChange('history')}>
                  Search history too
                </button>
              )}
            </p>
          ) : tab === 'history' && visibleKeys.length === 0 ? (
            <StateView
              kind="empty"
              size="section"
              illustration={<KeyHistoryIllustration />}
              title="No revoked or expired keys"
              description="Keys you revoke, or that reach their expiry date, stay here as a record."
            />
          ) : tab === 'stale' && visibleKeys.length === 0 ? (
            <StateView
              kind="done"
              size="section"
              title="Every active key has been used recently"
              description="Keys with no recorded use for 90 days appear here so you can review them."
            />
          ) : tab === 'active' && visibleKeys.length === 0 ? (
            <StateView
              kind="empty"
              size="section"
              illustration={<KeyIllustration />}
              title="No active API keys"
              description="All previous keys are revoked or expired. Create a new key if a tool needs read-only access."
              action={{ label: 'Create API key', icon: Plus, onClick: () => openCreate(null) }}
            />
          ) : (
            <ul className="api-keys-list" aria-label="API keys">
              {visibleKeys.map((apiKey) => (
                <ApiKeyEntry
                  key={apiKey.id}
                  apiKey={apiKey}
                  now={now}
                  memberNames={memberNames}
                  isNew={newKeyIds.has(apiKey.id)}
                  atCap={atCap}
                  onReplace={(target) => openCreate(target)}
                  onRevoke={(target) => setRevokingKey(target)}
                />
              ))}
            </ul>
          )}
        </>
      )}

      {createOpen && (
        <ApiKeyCreateDialog
          key={`${sessionScopeKey}:${createNonce}:${replacingKey?.id ?? 'new'}`}
          open
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          activeCount={counts.active}
          replacingKey={replacingKey}
          sessionScopeKey={sessionScopeKey}
          onClose={handleCreateDialogClose}
          onCreate={createRequest}
          onRefreshKeys={handleRefreshKeys}
          onCreatedMetadata={handleCreatedMetadata}
          onForbidden={handleForbidden}
        />
      )}

      <ApiKeyRevokeDialog
        key={revokingKey?.id ?? 'none'}
        apiKey={revokingKey}
        workspaceName={workspaceName}
        onClose={() => setRevokingKey(null)}
        onRevoke={(keyId) => revokeMutation.mutateAsync(keyId)}
        onRefreshKeys={handleRefreshKeys}
        onRevoked={(key) => toast.success(`Revoked ‘${key.name}’.`)}
        onForbidden={handleForbidden}
      />

      <ApiKeyQuickStartSheet
        open={quickStartOpen}
        onOpenChange={setQuickStartOpen}
        workspaceId={workspaceId}
      />
    </div>
  )
}
