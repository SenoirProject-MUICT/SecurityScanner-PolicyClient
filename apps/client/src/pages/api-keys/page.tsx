import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Clock, Plus, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { MainPage, MainPageHeader } from '@/components/main-page'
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
import { newTabProps } from '@/libs/new-tab'
import { useWorkspaceMembers, useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { canManageApiKeys } from '@/libs/workspaces/permissions'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { ApiKeyCreateDialog } from './api-key-create-dialog'
import { ApiKeyEntry } from './api-key-entry'
import { ApiKeyRevokeDialog } from './api-key-revoke-dialog'
import './api-keys.css'

const SORT_KEYS = {
  'expires-soonest': 'apiKeys.page.sortExpiresSoonest',
  'last-used': 'apiKeys.page.sortLastUsed',
  newest: 'apiKeys.page.sortNewest',
  name: 'apiKeys.page.sortName',
} as const satisfies Record<ApiKeySort, string>

export function ApiKeysPage() {
  const { t } = useTranslation('settings')
  const isMobile = useIsMobile()
  const navigate = useWorkspaceNavigate()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { workspaces } = useWorkspaces()
  const { role, isLoading: roleLoading } = useWorkspaceRole()
  const roleAllowed = canManageApiKeys(role)
  const workspaceName = workspaces.find((w) => w.id === workspaceId)?.name ?? t('apiKeys.page.workspaceFallback')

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
        ? t('apiKeys.page.replacedToast', { name: key.name })
        : t('apiKeys.page.createdToast', { name: key.name }),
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
  const showLoading = useLoadingIndicator(roleLoading || isLoading)
  if (!roleLoading && (!hasAccess || accessDenied)) {
    return (
      <MainPage className="api-keys-page">
        <StateView
          kind="no-access"
          headingLevel={1}
          title={t('apiKeys.page.noAccessTitle')}
          description={t('apiKeys.page.noAccessDescription')}
          action={{ label: t('apiKeys.page.backToPolicies'), onClick: () => navigate('/policies') }}
          secondaryAction={{ label: t('apiKeys.page.readApiGuide'), href: '/help/api', newTab: true }}
        />
      </MainPage>
    )
  }

  const createButtonDisabled = !hasLoaded || atCap
  const createButton = (
    <Button
      type="button"
      size={isMobile ? 'sm' : 'default'}
      disabled={createButtonDisabled}
      aria-label={t('apiKeys.page.createApiKey')}
      onClick={() => openCreate(null)}
    >
      <Plus data-icon="inline-start" aria-hidden="true" />
      {isMobile ? t('apiKeys.page.create') : t('apiKeys.page.createApiKey')}
    </Button>
  )

  return (
    <MainPage className="api-keys-page">
      <MainPageHeader
        title={t('apiKeys.page.title')}
        description={<p>
          {t('apiKeys.page.description')}{' '}
          <a className="api-keys-link whitespace-nowrap" href="/help/api" {...newTabProps('How to use a key')}>
            {t('apiKeys.page.howToUse')}
          </a>
        </p>}
        actions={<>
          <span className={`api-keys-capacity${atCap ? ' is-full' : ''}`}>
            <strong>{hasLoaded ? counts.active : '—'}</strong> {t('apiKeys.page.capacityOf', { max: API_KEY_MAX_ACTIVE })}
          </span>
          {!isEmptyWorkspace && (
            atCap ? (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                  {createButton}
                </TooltipTrigger>
                <TooltipContent>{t('apiKeys.page.capReason')}</TooltipContent>
              </Tooltip>
            ) : createButton
          )}
        </>}
      />

      {atCap && (
        <p className="api-keys-limit-line">
          <Clock aria-hidden="true" />
          <span>
            {t('apiKeys.page.limitLine')}
            {counts.stale > 0 && (
              <>
                {' '}
                <button type="button" className="api-keys-link whitespace-nowrap" onClick={() => handleTabChange('stale')}>
                  {t('apiKeys.page.showStale', { count: counts.stale })}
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
            message={t('apiKeys.page.refreshError', { time: formatClockTime(dataUpdatedAt) })}
            action={{ label: t('apiKeys.page.tryAgain'), onClick: () => void refetch() }}
          />
        </div>
      )}

      {roleLoading || isLoading || showLoading ? (
        <LoadingStatus visible={showLoading} label={t('apiKeys.page.loading')} className="api-keys-skeleton-list">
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
          title={t('apiKeys.page.loadErrorTitle')}
          description={t('apiKeys.page.loadErrorDescription')}
          action={{ label: t('apiKeys.page.tryAgain'), icon: RefreshCw, onClick: () => void refetch() }}
        />
      ) : isEmptyWorkspace ? (
        <StateView
          kind="empty"
          illustration={<KeyIllustration />}
          title={t('apiKeys.page.emptyTitle')}
          description={t('apiKeys.page.emptyDescription')}
          action={{ label: t('apiKeys.page.createApiKey'), icon: Plus, onClick: () => openCreate(null) }}
          secondaryAction={{ label: t('apiKeys.page.howKeysWork'), href: '/help/api', newTab: true }}
        />
      ) : (
        <>
          <div className="api-keys-bar">
            <div className="api-keys-tabs" role="tablist" aria-label={t('apiKeys.page.statusLabel')}>
              <button
                type="button"
                role="tab"
                className="api-keys-tab"
                aria-selected={tab === 'active'}
                onClick={() => handleTabChange('active')}
              >
                <span>{t('apiKeys.page.tabActive')}</span>
                <span className="api-keys-tab-count">{counts.active}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="api-keys-tab"
                aria-selected={tab === 'stale'}
                onClick={() => handleTabChange('stale')}
              >
                <span>{t('apiKeys.page.tabStale')}</span>
                <span className={`api-keys-tab-count${counts.stale > 0 ? ' is-warn' : ''}`}>{counts.stale}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="api-keys-tab"
                aria-selected={tab === 'history'}
                onClick={() => handleTabChange('history')}
              >
                <span>{isMobile ? t('apiKeys.page.tabHistoryMobile') : t('apiKeys.page.tabHistory')}</span>
                <span className="api-keys-tab-count">{counts.history}</span>
              </button>
            </div>

            <div className="api-keys-tools">
              {showSearch && (
                <label className="api-keys-search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={t('apiKeys.page.searchLabel')}
                    placeholder={t('apiKeys.page.searchLabel')}
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className="api-keys-search-clear"
                      aria-label={t('apiKeys.page.clearSearch')}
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
                      <span>{t(SORT_KEYS[effectiveSort])}</span>
                      <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuRadioGroup value={effectiveSort} onValueChange={(value) => setSort(value as ApiKeySort)}>
                    <DropdownMenuRadioItem value="expires-soonest" closeOnClick>{t('apiKeys.page.sortExpiresSoonest')}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="last-used" closeOnClick>{t('apiKeys.page.sortLastUsed')}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="newest" closeOnClick>{t('apiKeys.page.sortNewest')}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="name" closeOnClick>{t('apiKeys.page.sortName')}</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {query.trim() && visibleKeys.length === 0 ? (
            <p className="api-keys-empty-search" role="status">
              {t(tab === 'history' ? 'apiKeys.page.noMatchHistory' : tab === 'stale' ? 'apiKeys.page.noMatchStale' : 'apiKeys.page.noMatchActive', { query: query.trim() })}{' '}
              {tab !== 'history' && (
                <button type="button" className="api-keys-link" onClick={() => handleTabChange('history')}>
                  {t('apiKeys.page.searchHistory')}
                </button>
              )}
            </p>
          ) : tab === 'history' && visibleKeys.length === 0 ? (
            <StateView
              kind="empty"
              size="section"
              illustration={<KeyHistoryIllustration />}
              title={t('apiKeys.page.historyEmptyTitle')}
              description={t('apiKeys.page.historyEmptyDescription')}
            />
          ) : tab === 'stale' && visibleKeys.length === 0 ? (
            <StateView
              kind="done"
              size="section"
              title={t('apiKeys.page.staleEmptyTitle')}
              description={t('apiKeys.page.staleEmptyDescription')}
            />
          ) : tab === 'active' && visibleKeys.length === 0 ? (
            <StateView
              kind="empty"
              size="section"
              illustration={<KeyIllustration />}
              title={t('apiKeys.page.activeEmptyTitle')}
              description={t('apiKeys.page.activeEmptyDescription')}
              action={{ label: t('apiKeys.page.createApiKey'), icon: Plus, onClick: () => openCreate(null) }}
            />
          ) : (
            <ul className="api-keys-list" aria-label={t('apiKeys.page.listLabel')}>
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
        onRevoked={(key) => toast.success(t('apiKeys.page.revokedToast', { name: key.name }))}
        onForbidden={handleForbidden}
      />
    </MainPage>
  )
}
