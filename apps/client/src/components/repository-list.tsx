import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Link } from 'react-router'
import { AlertCircle, ChevronRight, CircleX, GitFork, GitPullRequest, LoaderCircle, Search, Star } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useSlashFocus } from '@/components/use-slash-focus'
import { Input } from '@/components/ui/input'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { formatCount } from '@/libs/format'
import { summarizeRepositoryAttention, type RepositoryAttentionSummary } from '@/libs/repositories/attention'
import { formatAsOf, formatRelative } from '@/libs/repositories/format'
import { useReviewRequests } from '@/libs/repositories/hooks'
import { useScannerStatuses, type ScannerRowState } from '@/libs/scanner/hooks'
import { ScannerRowStatus } from '@/components/scanner/scanner-row-status'
import { rowStatus } from '@/components/scanner/scanner-copy'
import {
  DEFAULT_REPOSITORY_FILTERS,
  activityTimestamp,
  collectLanguages,
  effectiveVisibility,
  filterAndSortRepositories,
  hasActiveRepositoryFilters,
  hasOnlySearchFilter,
  languageColor,
  type RepositoryFilters,
  type RepositorySortKey,
  type RepositoryVisibilityFilter,
} from '@/libs/repositories/list-model'
import { sharedRepositoryNames } from '@/libs/repositories/pull-request-groups'
import { isOutOfDate } from '@/libs/repositories/sync-health'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { ConnectedRepository } from '@/libs/repositories'
import { cn } from '@/libs/utils'

type RepositoryListProps = {
  repositories: ConnectedRepository[]
  /** Repositories of an account whose sync is failing, suspended or out of date: their counts are no longer current. */
  oldIds: ReadonlySet<string>
  /** Set just after a reconnect that brought history back: how many scans returned to each of that account's repositories. */
  returnedScans?: ReadonlyMap<string, number>
  isSyncing: boolean
  now: number
  /** Sits between the toolbar and the list for real sync failures/suspensions. */
  notice: React.ReactNode
}

const sortKeys: RepositorySortKey[] = ['open-prs', 'needs-attention', 'last-activity', 'stars', 'name']
const SORT_KEYS = { 'open-prs': 'repositories.list.sort.openPrs', 'needs-attention': 'repositories.list.sort.needsAttention', 'last-activity': 'repositories.list.sort.lastActivity', stars: 'repositories.list.sort.stars', name: 'repositories.list.sort.name' } as const
const VISIBILITY_KEYS = { all: 'repositories.list.visibility.all', public: 'repositories.list.visibility.public', private: 'repositories.list.visibility.private', internal: 'repositories.list.visibility.internal' } as const

export function RepositoryList({ repositories, oldIds, returnedScans, isSyncing, now, notice }: RepositoryListProps) {
  const { t } = useTranslation('reviews')
  const [filters, setFilters] = useState<RepositoryFilters>(DEFAULT_REPOSITORY_FILTERS)
  const filterRef = useRef<HTMLInputElement>(null)
  const details = useOpenRequestDetails(repositories)
  const scanners = useScannerStatuses(repositories.filter((repository) => repository.isLinked).map(({ id, name }) => ({ id, name })))

  useSlashFocus(filterRef)
  const sharedNames = sharedRepositoryNames(repositories)

  const languages = useMemo(() => collectLanguages(repositories), [repositories])
  const hasInternal = useMemo(() => repositories.some((repository) => effectiveVisibility(repository) === 'internal'), [repositories])
  const visibilityOptions: RepositoryVisibilityFilter[] = hasInternal ? ['all', 'public', 'private', 'internal'] : ['all', 'public', 'private']
  const effectiveFilters: RepositoryFilters = useMemo(() => ({
    ...filters,
    language: filters.language !== 'all' && languages.includes(filters.language) ? filters.language : 'all',
    visibility: filters.visibility === 'internal' && !hasInternal ? 'all' : filters.visibility,
  }), [filters, languages, hasInternal])

  const visible = useMemo(
    () => filterAndSortRepositories(
      repositories,
      details,
      effectiveFilters,
      (repository) => oldIds.has(repository.id) || repository.syncStatus === 'failed' || isOutOfDate(repository.lastSyncedAt, now),
    ),
    [repositories, details, effectiveFilters, oldIds, now],
  )

  const filtersActive = hasActiveRepositoryFilters(effectiveFilters)
  const onlySearch = hasOnlySearchFilter(effectiveFilters)

  function clearFilters() {
    setFilters((current) => ({ ...DEFAULT_REPOSITORY_FILTERS, sort: current.sort }))
    filterRef.current?.focus()
  }

  return <>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-56 xl:w-72">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={filterRef}
          type="search"
          aria-label={t('repositories.list.filterAria')}
          placeholder={t('repositories.list.filterPlaceholder')}
          className="rounded-[var(--radius-control)] pl-9 max-sm:h-11 max-sm:text-base"
          value={filters.search}
          onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))}
          onKeyDown={(event) => { if (event.key === 'Escape') setFilters((current) => ({ ...current, search: '' })) }}
        />
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-pressed={effectiveFilters.needsAttention}
        onClick={() => setFilters((current) => ({ ...current, needsAttention: !current.needsAttention }))}
        className={cn(
          'rounded-[var(--radius-control)] max-sm:h-11',
          effectiveFilters.needsAttention && 'border-[var(--danger-border)] bg-[var(--danger-surface)] font-medium text-[var(--danger-text)] hover:bg-[var(--danger-surface)] hover:text-[var(--danger-text)]',
        )}
      >
        {t('repositories.list.needsAttention')}
      </Button>
      <Select
        value={effectiveFilters.visibility}
        onValueChange={(value) => setFilters((current) => ({ ...current, visibility: (value ?? 'all') as RepositoryVisibilityFilter }))}
      >
        <SelectTrigger aria-label={t('repositories.list.visibilityAria')} className="min-w-[118px] rounded-[var(--radius-control)] max-sm:h-11">
          <span>{t(VISIBILITY_KEYS[effectiveFilters.visibility])}</span>
        </SelectTrigger>
        <SelectContent align="start">
          {visibilityOptions.map((option) => (
            <SelectItem key={option} value={option}>{t(VISIBILITY_KEYS[option])}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {languages.length > 0 && <Select
        value={effectiveFilters.language}
        onValueChange={(value) => setFilters((current) => ({ ...current, language: value ?? 'all' }))}
      >
        <SelectTrigger aria-label={t('repositories.list.languageAria')} className="min-w-[126px] rounded-[var(--radius-control)] max-sm:h-11">
          <span className="inline-flex items-center gap-1.5">
            {effectiveFilters.language !== 'all' && <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: languageColor(effectiveFilters.language) ?? undefined }} />}
            <span>{effectiveFilters.language === 'all' ? t('repositories.list.allLanguages') : effectiveFilters.language}</span>
          </span>
        </SelectTrigger>
        <SelectContent align="start">
          <SelectItem value="all">{t('repositories.list.allLanguages')}</SelectItem>
          {languages.map((language) => (
            <SelectItem key={language} value={language}>
              <span className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: languageColor(language) ?? undefined }} />
                <span>{language}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>}
      <div className="flex items-center gap-2 sm:ml-auto">
        <span className="shrink-0 text-sm text-muted-foreground">{t('repositories.list.sortBy')}</span>
        <Select
          value={effectiveFilters.sort}
          onValueChange={(value) => setFilters((current) => ({ ...current, sort: (value ?? 'open-prs') as RepositorySortKey }))}
        >
          <SelectTrigger aria-label={t('repositories.list.sortAria')} className="min-w-[152px] rounded-[var(--radius-control)] max-sm:h-11">
            <span>{t(SORT_KEYS[effectiveFilters.sort])}</span>
          </SelectTrigger>
          <SelectContent align="end">
            {sortKeys.map((option) => (
              <SelectItem key={option} value={option}>{t(SORT_KEYS[option])}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {filtersActive && <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={clearFilters}>{t('repositories.list.clearFilters')}</Button>}
    </div>
    {notice}
    <section aria-label={t('repositories.list.ariaLabel')}>
      {visible.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-[var(--radius-surface,0.75rem)] border border-dashed border-[var(--border-default)] px-4 py-12 text-center text-muted-foreground">
          <p className="[overflow-wrap:anywhere]">
            {onlySearch ? t('repositories.list.noMatchSearch', { query: filters.search.trim() }) : t('repositories.list.noMatch')}
          </p>
          <Button variant="ghost" className="max-sm:h-11" onClick={clearFilters}>{onlySearch ? t('repositories.list.clearFilter') : t('repositories.list.clearFilters')}</Button>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] max-sm:flex max-sm:flex-col max-sm:gap-3 max-sm:divide-y-0 max-sm:border-0">
          {visible.map((repository) => (
            <li key={repository.id} className="min-w-0">
              <RepositoryRow
                repository={repository}
                name={sharedNames.has(repository.name) ? repository.fullName : repository.name}
                details={details.get(repository.id)}
                scanner={scanners.get(repository.id) ?? 'checking'}
                isConnectionOld={oldIds.has(repository.id)}
                returned={earlierScans(returnedScans?.get(repository.id), t)}
                isSyncing={isSyncing}
                now={now}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  </>
}

/** Placeholder boxes sized like the redesigned toolbar and rows so nothing shifts while loading. */
export function RepositoryListSkeleton({ visible }: { visible?: boolean } = {}) {
  const { t } = useTranslation('reviews')
  return <LoadingStatus visible={visible} label={t('repositories.list.loading')}>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Skeleton className="h-9 w-full sm:w-64 lg:w-72 max-sm:h-11" />
      <Skeleton className="h-8 w-32 max-sm:h-11" />
      <Skeleton className="h-8 w-32 max-sm:h-11" />
      <Skeleton className="h-8 w-40 sm:ml-auto max-sm:h-11" />
    </div>
    <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] max-sm:flex max-sm:flex-col max-sm:gap-3 max-sm:divide-y-0 max-sm:border-0">
      {[0, 1, 2].map((item) => (
        <div key={item} className="flex flex-col gap-3 px-3 py-4 sm:flex-row sm:items-center sm:justify-between max-sm:rounded-[var(--radius-surface,0.75rem)] max-sm:border max-sm:border-[var(--border-subtle)] max-sm:bg-card max-sm:p-3.5">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-5 w-14 rounded-full" />
            </div>
            <Skeleton className="h-3.5 w-72 max-w-full" />
            <div className="flex items-center gap-4">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-10" />
              <Skeleton className="h-3 w-10" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-4 w-14" />
          </div>
        </div>
      ))}
    </div>
  </LoadingStatus>
}

type RowProps = {
  repository: ConnectedRepository
  /** The short name, or the full one when another account has a repository called the same. */
  name: string
  details: RepositoryAttentionSummary | undefined
  scanner: ScannerRowState
  isConnectionOld: boolean
  /** What came back to this repository after a reconnect, while that is being said. */
  returned: string | null
  isSyncing: boolean
  now: number
}

function RepositoryRow({ repository, name, details, scanner, isConnectionOld, returned, isSyncing, now }: RowProps) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const failed = repository.syncStatus === 'failed'
  const outOfDate = isOutOfDate(repository.lastSyncedAt, now)
  // Old numbers are never styled or described as current ones.
  const isOld = isConnectionOld || failed || outOfDate
  const syncing = isSyncing || repository.syncStatus === 'syncing'
  const count = repository.openRequestCount
  const isUnknown = count === 0 && repository.lastSyncedAt === null
  // Attention uses the same cached open pull requests as Overview, even when the last full sync is old.
  const hasDetails = count > 0 && Boolean(details)
  const updatedDate = activityTimestamp(repository, details, isOld)
  const dotColor = languageColor(repository.language)
  const visibility = effectiveVisibility(repository)
  const visLabel = t(VISIBILITY_KEYS[visibility])
  const starsCount = typeof repository.starsCount === 'number' && Number.isFinite(repository.starsCount) ? repository.starsCount : 0
  const forksCount = typeof repository.forksCount === 'number' && Number.isFinite(repository.forksCount) ? repository.forksCount : 0

  // The row's accessible name is built explicitly so decorative metadata stays quiet for screen readers.
  const spoken = [
    name,
    visibility,
    isUnknown ? t('repositories.list.aria.notCounted') : t(count === 1 ? 'repositories.list.aria.openOne' : 'repositories.list.aria.openOther', { count, asOf: isOld && repository.lastSyncedAt ? t('repositories.list.aria.asOf', { date: formatAsOf(repository.lastSyncedAt) }) : '' }),
    hasDetails && details!.failing > 0 && t('repositories.list.failingChecks', { count: details!.failing }),
    hasDetails && details!.drafts > 0 && plural(details!.drafts, t('repositories.list.draftWord'), t),
    returned,
    failed ? t('repositories.list.aria.syncFailed') : syncing ? t('repositories.list.aria.syncing') : updatedDate && t('repositories.list.aria.updated', { when: formatRelative(updatedDate) }),
    repository.language,
    t('repositories.list.aria.stars', { count: starsCount }),
    t('repositories.list.aria.forks', { count: forksCount }),
    rowStatus(scanner, t).label,
  ].filter(Boolean).join(', ')

  return <Link
    to={withWorkspaceId(`/repositories/${repository.id}`, workspaceId)}
    title={repository.fullName}
    aria-label={spoken}
    className={cn(
      'flex min-h-14 items-center justify-between gap-6 px-3 py-4 transition-colors duration-[var(--motion-fast)] hover:bg-[var(--surface-hover)] active:bg-[var(--surface-selected)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]',
      'max-sm:flex-col max-sm:items-stretch max-sm:gap-3 max-sm:rounded-[var(--radius-surface,0.75rem)] max-sm:border max-sm:border-[var(--border-subtle)] max-sm:bg-card max-sm:p-3.5 max-sm:shadow-[0_1px_2px_rgba(0,0,0,0.03)]',
    )}
  >
    <div aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[15px] font-semibold text-foreground">{name}</span>
        <Badge variant="outline" className="h-5 shrink-0 px-2 text-[11px] font-normal text-muted-foreground">{visLabel}</Badge>
        <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground sm:hidden" />
      </div>
      {repository.description && (
        <p className="line-clamp-2 max-w-[72ch] text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {repository.description}
        </p>
      )}
      {failed ? (
        <p className="flex items-start gap-1.5 text-xs text-[var(--danger-text)]">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <span className="line-clamp-2 [overflow-wrap:anywhere]">
            {t(repository.lastSyncedAt ? 'repositories.list.syncFailedFrom' : 'repositories.list.syncFailed', { from: repository.lastSyncedAt ? formatAsOf(repository.lastSyncedAt) : '' })} {repository.syncError}
          </span>
        </p>
      ) : syncing ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />{t('repositories.list.syncing')}
        </p>
      ) : outOfDate && !isConnectionOld ? (
        <p className="text-xs text-[var(--warning-text)]">{t('repositories.list.lastSynced', { when: formatRelative(repository.lastSyncedAt!) })}</p>
      ) : null}
      {returned && <p className="text-xs text-muted-foreground">{returned}</p>}
      <ScannerRowStatus status={scanner} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {repository.language && dotColor && (
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: dotColor }} />
            <span>{repository.language}</span>
          </span>
        )}
        <span className="inline-flex items-center gap-1 tabular-nums">
          <Star className="size-3.5 shrink-0" />
          <span>{formatCount(starsCount)}</span>
        </span>
        <span className="inline-flex items-center gap-1 tabular-nums">
          <GitFork className="size-3.5 shrink-0" />
          <span>{formatCount(forksCount)}</span>
        </span>
        {updatedDate && (
          <span>
            {isOld && repository.lastSyncedAt ? t('repositories.list.asOf', { date: formatAsOf(repository.lastSyncedAt) }) : t('repositories.list.updated', { when: formatRelative(updatedDate) })}
          </span>
        )}
      </div>
    </div>

    <div aria-hidden="true" className="flex shrink-0 flex-wrap items-center gap-3 max-sm:justify-between max-sm:border-t max-sm:border-[var(--border-subtle)] max-sm:pt-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {hasDetails && details!.failing > 0 && (
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-item)] border border-[var(--danger-border)] bg-[var(--danger-surface)] px-2 py-0.5 text-xs text-[var(--danger-text)]">
            <CircleX className="size-3 shrink-0" />
            <span>{t('repositories.list.failingChecks', { count: details!.failing })}</span>
          </span>
        )}
        {hasDetails && details!.drafts > 0 && (
          <span className="rounded-[var(--radius-item)] border border-[var(--border-default)] px-2 py-0.5 text-xs text-muted-foreground">
            {plural(details!.drafts, t('repositories.list.draftWord'), t)}
          </span>
        )}
      </div>
      <span className={cn(
        'inline-flex items-center gap-1.5 text-sm tabular-nums',
        count === 0 ? 'text-muted-foreground' : isOld ? 'text-muted-foreground underline decoration-dashed decoration-[var(--border-strong)] underline-offset-4' : 'font-medium text-foreground',
      )}>
        <GitPullRequest className="size-4 shrink-0 text-muted-foreground" />
        <span>{isUnknown ? '—' : t('repositories.list.openCount', { count })}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground max-sm:hidden" />
    </div>
  </Link>
}

/** Drafts, failing checks and the latest activity of each repository's open pull requests. */
function useOpenRequestDetails(repositories: ConnectedRepository[]) {
  const { requests, refetch } = useReviewRequests({ repositoryId: null, state: 'open' })
  // The server imports in the background, so read the pull requests again when a sync changes something.
  const version = repositories.map((repository) => `${repository.lastSyncedAt}:${repository.openRequestCount}`).join()
  useEffect(() => { void refetch() }, [version, refetch])
  return summarizeRepositoryAttention(requests)
}

function earlierScans(count: number | undefined, t: TFunction<'reviews'>) {
  if (count === undefined) return null
  return count ? t(count === 1 ? 'repositories.list.earlierOne' : 'repositories.list.earlierOther', { count }) : t('repositories.list.noEarlier')
}

function plural(count: number, word: string, t: TFunction<'reviews'>) {
  return word === t('repositories.list.draftWord') ? t(count === 1 ? 'repositories.list.draftOne' : 'repositories.list.draftOther', { count }) : `${count} ${word}${count === 1 ? '' : 's'}`
}
