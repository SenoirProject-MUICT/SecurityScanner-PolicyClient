import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AlertCircle, ChevronRight, CircleX, GitPullRequest, LoaderCircle, Lock, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSlashFocus } from '@/components/use-slash-focus'
import { Input } from '@/components/ui/input'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { formatAsOf, formatRelative } from '@/libs/repositories/format'
import { useReviewRequests } from '@/libs/repositories/hooks'
import { useScannerStatuses } from '@/libs/scanner/hooks'
import { ScannerRowStatus } from '@/components/scanner/scanner-row-status'
import { rowStatus } from '@/components/scanner/scanner-copy'
import type { RepositoryScannerStatus } from '@/libs/scanner'
import { isOutOfDate } from '@/libs/repositories/sync-health'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { ConnectedRepository, ReviewRequest } from '@/libs/repositories'
import { cn } from '@/libs/utils'

type RepositoryListProps = {
  repositories: ConnectedRepository[]
  /** The connection's counts are no longer current, and this is their date; null while they are. */
  countsFrom: string | null
  isSyncing: boolean
  now: number
  /** Sits between the filter and the list. */
  notice: React.ReactNode
}

type Details = { drafts: number; failing: number; updatedAt: string }

const columns = 'grid grid-cols-[minmax(0,1fr)_auto_16px] gap-x-3 md:grid-cols-[minmax(0,2fr)_112px_minmax(0,1.4fr)_16px] md:gap-x-6 lg:grid-cols-[minmax(0,2fr)_144px_minmax(0,1.6fr)_152px_16px]'

export function RepositoryList({ repositories, countsFrom, isSyncing, now, notice }: RepositoryListProps) {
  const [search, setSearch] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)
  const details = useOpenRequestDetails(repositories)
  const scanners = useScannerStatuses(repositories.filter((repository) => repository.isLinked).map(({ id, name }) => ({ id, name })))

  useSlashFocus(filterRef)

  const term = search.trim().toLowerCase()
  const visible = repositories
    .filter((repository) => repository.fullName.toLowerCase().includes(term))
    .sort((a, b) => b.openRequestCount - a.openRequestCount || a.name.localeCompare(b.name))
  const open = visible.filter((repository) => repository.openRequestCount > 0)
  const quiet = visible.filter((repository) => repository.openRequestCount === 0 && repository.lastSyncedAt !== null)
  const unknown = visible.filter((repository) => repository.openRequestCount === 0 && repository.lastSyncedAt === null)
  const group = (title: string, items: ConnectedRepository[], compact: boolean) => items.length > 0 && <div>
    <div className="flex items-baseline gap-2 px-3 pt-6 pb-2 max-sm:px-1">
      <h2 className="text-[length:var(--type-sm)] font-medium">{title}</h2>
      <span className="text-[length:var(--type-sm)] text-muted-foreground tabular-nums">{items.length}</span>
      {countsFrom && <span className="ml-auto text-xs text-[var(--warning-text)]">as of {formatAsOf(countsFrom)}</span>}
    </div>
    <ul>{items.map((repository) => <li key={repository.id} className="min-w-0">
      <RepositoryRow repository={repository} details={details.get(repository.id)} scanner={scanners.get(repository.id) ?? null} isConnectionOld={countsFrom !== null} isSyncing={isSyncing} now={now} compact={compact} />
    </li>)}</ul>
  </div>

  return <>
    <div className="mb-4 relative w-full sm:max-w-80">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input ref={filterRef} type="search" aria-label="Filter repositories" placeholder="Filter repositories" className="rounded-[var(--radius-control)] pl-9 max-sm:h-11 max-sm:text-base" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setSearch('') }} />
    </div>
    {notice}
    <section aria-label="Repositories">
      <div aria-hidden="true" className={cn(columns, 'h-8 items-center border-b border-[var(--border-subtle)] px-3 text-xs text-muted-foreground max-sm:hidden')}>
        <span>Repository</span><span>Open pull requests</span><span>Needs attention</span><span className="max-lg:hidden">Last activity</span><span />
      </div>
      {visible.length === 0 && <div className="flex flex-col items-center gap-2 py-12 text-center text-muted-foreground">
        <p className="[overflow-wrap:anywhere]">No repositories match “{search.trim()}”.</p>
        <Button variant="ghost" className="max-sm:h-11" onClick={() => { setSearch(''); filterRef.current?.focus() }}>Clear filter</Button>
      </div>}
      {group(countsFrom ? 'Had open pull requests' : 'With open pull requests', open, false)}
      {group(countsFrom ? 'Had none open' : 'No open pull requests', quiet, true)}
      {group('Not synced yet', unknown, true)}
    </section>
  </>
}

/** The same boxes as the loaded list, so nothing moves when the data arrives. */
export function RepositoryListSkeleton() {
  return <LoadingStatus label="Loading repositories">
    <Skeleton className="mb-4 h-9 w-full sm:w-80 max-sm:h-11" />
    <div className={cn(columns, 'h-8 items-center border-b border-[var(--border-subtle)] px-3 text-xs text-muted-foreground max-sm:hidden')}>
      <span>Repository</span><span>Open pull requests</span><span>Needs attention</span><span className="max-lg:hidden">Last activity</span><span />
    </div>
    {[0, 1, 2].map((item) => <div key={item} className={cn(columns, 'min-h-14 items-center px-3 max-sm:px-1')}>
      <span className="flex flex-col gap-1.5"><Skeleton className="h-3.5 w-40" /><Skeleton className="h-3 w-20 sm:hidden" /></span>
      <Skeleton className="h-3.5 w-6" /><Skeleton className="h-5 w-30 max-md:hidden" /><Skeleton className="h-3 w-20 max-lg:hidden" /><span />
    </div>)}
  </LoadingStatus>
}

type RowProps = { repository: ConnectedRepository; details: Details | undefined; scanner: RepositoryScannerStatus | null; isConnectionOld: boolean; isSyncing: boolean; now: number; compact: boolean }

function RepositoryRow({ repository, details, scanner, isConnectionOld, isSyncing, now, compact }: RowProps) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const failed = repository.syncStatus === 'failed'
  const outOfDate = isOutOfDate(repository.lastSyncedAt, now)
  // Old numbers are never styled or described as current ones.
  const isOld = isConnectionOld || failed || outOfDate
  const syncing = isSyncing || repository.syncStatus === 'syncing'
  const count = repository.openRequestCount
  const isUnknown = count === 0 && repository.lastSyncedAt === null
  const showDetails = !isOld && count > 0 && details
  const activity = showDetails ? details.updatedAt : repository.lastSyncedAt

  // The row's name is built, so the visual cells are hidden from screen readers.
  const spoken = [
    repository.name,
    repository.isPrivate && 'private',
    isUnknown ? 'pull requests not counted yet' : `${count} open pull ${count === 1 ? 'request' : 'requests'}${isOld && repository.lastSyncedAt ? `, as of ${formatAsOf(repository.lastSyncedAt)}` : ''}`,
    showDetails && details.failing > 0 && `${details.failing} with failing checks`,
    showDetails && details.drafts > 0 && plural(details.drafts, 'draft'),
    failed ? 'sync failed' : syncing ? 'syncing' : activity && `updated ${formatRelative(activity)}`,
    scanner && rowStatus(scanner).label,
  ].filter(Boolean).join(', ')

  const second = failed
    ? <span className="flex items-start gap-1.5 text-xs text-[var(--danger-text)]"><AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" /><span className="line-clamp-2 [overflow-wrap:anywhere]">Sync failed{repository.lastSyncedAt ? `, count from ${formatAsOf(repository.lastSyncedAt)}` : ''}. {repository.syncError}</span></span>
    : syncing
      ? <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />Syncing</span>
      : outOfDate && !isConnectionOld
        ? <span className="block text-xs text-[var(--warning-text)]">Last synced {formatRelative(repository.lastSyncedAt!)}</span>
        : showDetails && <span className="block truncate text-xs text-muted-foreground md:hidden">
            {details.failing > 0 && <><span className="text-[var(--danger-text)]">{details.failing} failing</span> · </>}
            {details.drafts > 0 && <>{plural(details.drafts, 'draft')} · </>}
            updated {formatRelative(details.updatedAt)}
          </span>

  return <Link
    to={withWorkspaceId(`/repositories/${repository.id}`, workspaceId)}
    title={repository.fullName}
    aria-label={spoken}
    className={cn(columns, 'items-center rounded-[var(--radius-item)] px-3 transition-colors duration-[var(--motion-fast)] hover:bg-[var(--surface-hover)] active:bg-[var(--surface-selected)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] max-sm:px-1', compact ? 'min-h-11 sm:min-h-11 max-sm:min-h-12' : 'min-h-14 max-sm:min-h-15')}
  >
    <span aria-hidden="true" className="flex min-w-0 flex-col gap-0.5 py-1.5">
      <span className="flex items-center gap-1.5">
        <span className={cn('truncate', !compact && 'font-medium')}>{repository.name}</span>
        {repository.isPrivate && <Lock className="size-3.5 shrink-0 text-muted-foreground" />}
      </span>
      <ScannerRowStatus status={scanner} />
      {second && <span className={cn(!failed && !syncing && !(outOfDate && !isConnectionOld) ? '' : 'lg:hidden')}>{second}</span>}
    </span>
    <span aria-hidden="true" className={cn('flex items-center gap-1.5 tabular-nums', count === 0 ? 'text-muted-foreground' : isOld ? 'text-muted-foreground underline decoration-dashed decoration-[var(--border-strong)] underline-offset-4' : '')}>
      {count > 0 && <GitPullRequest className="size-4 text-muted-foreground" />}
      {isUnknown ? '—' : count}
    </span>
    <span aria-hidden="true" className="flex flex-wrap items-center gap-2 max-md:hidden">
      {showDetails && !failed ? <>
        {details.failing > 0 && <span className="inline-flex items-center gap-1 rounded-[var(--radius-item)] border border-[var(--danger-border)] bg-[var(--danger-surface)] px-2 py-0.5 text-xs text-[var(--danger-text)]"><CircleX className="size-3" />{details.failing} with failing checks</span>}
        {details.drafts > 0 && <span className="rounded-[var(--radius-item)] border border-[var(--border-default)] px-2 py-0.5 text-xs text-muted-foreground">{plural(details.drafts, 'draft')}</span>}
        {details.failing === 0 && details.drafts === 0 && <span className="text-muted-foreground">—</span>}
      </> : <span className="text-muted-foreground">—</span>}
    </span>
    <span aria-hidden="true" className="text-[length:var(--type-sm)] text-muted-foreground max-lg:hidden">
      {failed ? <span className="text-[var(--danger-text)]">Sync failed</span>
        : syncing ? <span className="inline-flex items-center gap-1.5"><LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />Syncing</span>
        : outOfDate && !isConnectionOld ? <span className="rounded-[var(--radius-item)] bg-[var(--warning-surface)] px-2 py-0.5 text-xs text-[var(--warning-text)]">Last synced {formatRelative(repository.lastSyncedAt!)}</span>
        : activity ? formatRelative(activity) : '—'}
    </span>
    <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
  </Link>
}

/** Drafts, failing checks and the latest activity of each repository's open pull requests. */
function useOpenRequestDetails(repositories: ConnectedRepository[]) {
  const { requests, refetch } = useReviewRequests({ repositoryId: null, state: 'open' })
  // The server imports in the background, so read the pull requests again when a sync changes something.
  const version = repositories.map((repository) => `${repository.lastSyncedAt}:${repository.openRequestCount}`).join()
  useEffect(() => { void refetch() }, [version, refetch])
  return summarizeByRepository(requests)
}

function summarizeByRepository(requests: ReviewRequest[]) {
  const summaries = new Map<string, Details>()
  for (const request of requests) {
    const current = summaries.get(request.repositoryId) ?? { drafts: 0, failing: 0, updatedAt: request.updatedAt }
    summaries.set(request.repositoryId, {
      drafts: current.drafts + (request.isDraft ? 1 : 0),
      failing: current.failing + (request.checksState === 'failure' ? 1 : 0),
      updatedAt: request.updatedAt > current.updatedAt ? request.updatedAt : current.updatedAt,
    })
  }
  return summaries
}

function plural(count: number, word: string) { return `${count} ${word}${count === 1 ? '' : 's'}` }
