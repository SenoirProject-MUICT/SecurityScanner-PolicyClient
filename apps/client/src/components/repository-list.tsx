import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { AlertCircle, ChevronRight, GitPullRequest, LoaderCircle, Lock, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { formatAsOf, formatRelative } from '@/libs/repositories/format'
import { useReviewRequests } from '@/libs/repositories/hooks'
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
  /** Sits beside the filter. */
  syncMenu: React.ReactNode
  /** Sits between the filter and the list. */
  notice: React.ReactNode
}

type Details = { drafts: number; failing: number; updatedAt: string }

export function RepositoryList({ repositories, countsFrom, isSyncing, now, syncMenu, notice }: RepositoryListProps) {
  const [search, setSearch] = useState('')
  const details = useOpenRequestDetails(repositories)

  const term = search.trim().toLowerCase()
  const visible = repositories
    .filter((repository) => repository.fullName.toLowerCase().includes(term))
    .sort((a, b) => b.openRequestCount - a.openRequestCount || a.name.localeCompare(b.name))
  const open = visible.filter((repository) => repository.openRequestCount > 0)
  const quiet = visible.filter((repository) => repository.openRequestCount === 0 && repository.lastSyncedAt !== null)
  const unknown = visible.filter((repository) => repository.openRequestCount === 0 && repository.lastSyncedAt === null)
  const group = (title: string, items: ConnectedRepository[], compact: boolean) => items.length > 0 && <div className="mb-6">
    <div className="flex items-baseline gap-2 border-b px-2 pb-1.5 max-sm:px-0.5">
      <h2 className="text-[13px] font-medium">{title}</h2>
      <span className="text-[13px] text-muted-foreground tabular-nums">{items.length}</span>
      {countsFrom && <span className="ml-auto text-xs text-[var(--warning-text)]">as of {formatAsOf(countsFrom)}</span>}
    </div>
    <ul>{items.map((repository) => <li key={repository.id} className="min-w-0 border-b">
      <RepositoryRow repository={repository} details={details.get(repository.id)} isConnectionOld={countsFrom !== null} isSyncing={isSyncing} now={now} compact={compact} />
    </li>)}</ul>
  </div>

  return <>
    <div className="mb-4 flex justify-between gap-3 max-sm:flex-col max-sm:gap-2">
      <div className="relative w-full sm:max-w-70">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label="Filter repositories" placeholder="Filter repositories" className="rounded-full pl-9 max-sm:h-11" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      {syncMenu}
    </div>
    {notice}
    <section aria-label="Repositories">
      {visible.length === 0 && <p className="py-6 text-center text-muted-foreground [overflow-wrap:anywhere]">No repositories match “{search.trim()}”.</p>}
      {group(countsFrom ? 'Had open pull requests' : 'With open pull requests', open, false)}
      {group(countsFrom ? 'Had none open' : 'No open pull requests', quiet, true)}
      {group('Not synced yet', unknown, true)}
    </section>
  </>
}

type RowProps = { repository: ConnectedRepository; details: Details | undefined; isConnectionOld: boolean; isSyncing: boolean; now: number; compact: boolean }

function RepositoryRow({ repository, details, isConnectionOld, isSyncing, now, compact }: RowProps) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const failed = repository.syncStatus === 'failed'
  const outOfDate = isOutOfDate(repository.lastSyncedAt, now)
  // Old numbers are never styled or described as current ones.
  const isOld = isConnectionOld || failed || outOfDate
  const syncing = isSyncing || repository.syncStatus === 'syncing'
  const count = repository.openRequestCount
  const isUnknown = count === 0 && repository.lastSyncedAt === null
  const showDetails = !isOld && count > 0 && details

  return <Link
    to={withWorkspaceId(`/repositories/${repository.id}`, workspaceId)}
    title={repository.fullName}
    className={cn('flex items-center gap-3.5 rounded-md px-2 transition-colors hover:bg-muted/55 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none max-sm:gap-2.5 max-sm:px-0.5', compact ? 'min-h-10 py-1.5 max-sm:min-h-11' : 'min-h-13 py-2 max-sm:min-h-14')}
  >
    <span className={cn(
      'inline-flex h-7 w-15 shrink-0 items-center justify-center gap-1 rounded-lg border border-transparent tabular-nums max-sm:w-13.5',
      count === 0 ? 'h-6 text-muted-foreground' : isOld ? 'border-dashed border-muted-foreground/55 text-[15px] text-muted-foreground' : 'bg-secondary text-[15px] font-medium',
    )}>
      {count > 0 && <GitPullRequest aria-hidden="true" className="size-3.5 text-muted-foreground" />}
      <span aria-hidden={isUnknown || undefined}>{isUnknown ? '—' : count}</span>
      <span className="sr-only">{isUnknown ? 'Pull requests not counted yet' : ` open pull ${count === 1 ? 'request' : 'requests'}${isOld && repository.lastSyncedAt ? `, as of ${formatAsOf(repository.lastSyncedAt)}` : ''}`}</span>
    </span>
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-1.5">
        <span className={cn('truncate', !compact && 'font-medium')}>{repository.name}</span>
        {repository.isPrivate && <><Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /><span className="sr-only">Private</span></>}
      </span>
      {failed
        ? <span className="flex items-start gap-1.5 text-[12.5px] leading-[18px] text-destructive">
            <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span className="line-clamp-2 [overflow-wrap:anywhere]">Sync failed{repository.lastSyncedAt ? `, count from ${formatAsOf(repository.lastSyncedAt)}` : ''}. {repository.syncError}</span>
          </span>
        : syncing
          ? <span className="flex items-center gap-1.5 text-[12.5px] leading-[18px] text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />Syncing</span>
          : outOfDate && !isConnectionOld
            ? <span className="block text-[12.5px] leading-[18px] text-[var(--warning-text)]">Last synced {formatRelative(repository.lastSyncedAt!)}</span>
            : showDetails && <span className="block text-[12.5px] leading-[18px] text-muted-foreground sm:hidden">
                {details.failing > 0 && <><span className="text-destructive">{details.failing} failing</span> · </>}
                {details.drafts > 0 && <>{plural(details.drafts, 'draft')} · </>}
                updated {formatRelative(details.updatedAt)}
              </span>}
    </span>
    {showDetails && !failed && <span className="flex shrink-0 items-center gap-3 text-[12.5px] whitespace-nowrap text-muted-foreground max-sm:hidden">
      {details.failing > 0 && <span className="text-destructive">{details.failing} with failing checks</span>}
      {details.drafts > 0 && <span>{plural(details.drafts, 'draft')}</span>}
      <span>updated {formatRelative(details.updatedAt)}</span>
    </span>}
    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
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
