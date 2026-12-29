import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ChevronRight, Search } from 'lucide-react'
import { StateView } from '@/components/state-view/state-view'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useSlashFocus } from '@/components/use-slash-focus'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { cn } from '@/libs/utils'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { onDate } from '@/libs/disconnected-history/format'
import type { DisconnectedRepository } from '@/libs/disconnected-history/types'

const listClass = 'divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] max-sm:flex max-sm:flex-col max-sm:gap-3 max-sm:divide-y-0 max-sm:border-0'
const rowClass = 'flex min-h-14 items-center justify-between gap-6 px-3 py-4 max-sm:rounded-[var(--radius-surface,0.75rem)] max-sm:border max-sm:border-[var(--border-subtle)] max-sm:bg-card max-sm:p-3.5'

type DisconnectedRepositoriesProps = {
  repositories: DisconnectedRepository[]
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  /** Sits beside the filter: the Connected / Disconnected switch, or a heading. */
  leading: ReactNode
  hasConnected: boolean
}

/** What is left of repositories Zentra can no longer read. */
export function DisconnectedRepositories({ repositories, isLoading, isError, onRetry, leading, hasConnected }: DisconnectedRepositoriesProps) {
  const { t } = useTranslation('reviews')
  const [search, setSearch] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)
  useSlashFocus(filterRef)
  const query = search.trim().toLowerCase()
  const visible = query ? repositories.filter((repository) => repository.full_name.toLowerCase().includes(query)) : repositories

  function clearSearch() {
    setSearch('')
    filterRef.current?.focus()
  }

  return <>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      {leading}
      {!isError && <div className="relative w-full sm:w-72">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input ref={filterRef} type="search" aria-label={t('repositories.disconnectedList.filterAria')} placeholder={t('repositories.disconnectedList.filterPlaceholder')} className="rounded-[var(--radius-control)] pl-9 max-sm:h-11 max-sm:text-base" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>}
    </div>
    {isLoading
      ? <div role="status" aria-label={t('repositories.disconnectedList.loadingAria')} className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
          {[0, 1, 2].map((row) => <div key={row} aria-hidden="true" className="flex flex-col gap-2 px-3 py-4">
            <Skeleton className="h-4 w-48" /><Skeleton className="h-3.5 w-36" /><Skeleton className="h-3 w-64 max-w-full" />
          </div>)}
        </div>
      : isError
        ? <StateView kind="error" size="section" title={t('repositories.disconnectedList.loadFailed')} description={hasConnected ? t('repositories.disconnectedList.loadFailedWithConnected') : t('repositories.disconnectedList.loadFailedBody')} action={{ label: t('repositories.tryAgain'), onClick: onRetry }} />
        : visible.length
          ? <ul aria-label={t('repositories.disconnectedList.title')} className={listClass}>
              {visible.map((repository) => <li key={repository.id} className="min-w-0"><Row repository={repository} /></li>)}
            </ul>
          : <StateView kind="no-results" size="section" title={t('repositories.disconnectedList.noMatchTitle', { query: search.trim() })} description={t('repositories.disconnectedList.noMatchBody')} action={{ label: t('repositories.disconnectedList.clearFilter'), onClick: clearSearch }} />}
  </>
}

function Row({ repository }: { repository: DisconnectedRepository }) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { scan_count: scans, review_count: reviews, open_review_count: onHold } = repository
  const reason = repository.disconnected_reason === 'repository_removed' ? t('repositories.disconnectedList.removedReason') : t('repositories.disconnectedList.disconnectedReason')
  const body = <span className="flex min-w-0 flex-1 flex-col gap-1">
    <span className="text-[15px] font-semibold text-foreground [overflow-wrap:anywhere]">{repository.name}</span>
    <span className="text-sm text-muted-foreground">
      {scans === 0 ? t('repositories.disconnectedList.noScans') : <>
        {t(scans === 1 ? 'repositories.disconnectedList.scanOne' : 'repositories.disconnectedList.scanOther', { count: scans })}
        {reviews !== null && ` · ${t(reviews === 1 ? 'repositories.disconnectedList.reviewOne' : 'repositories.disconnectedList.reviewOther', { count: reviews })}`}
        {onHold ? <> · <span className="text-[var(--warning-text)]">{t('repositories.disconnectedList.onHold', { count: onHold })}</span></> : null}
      </>}
    </span>
    <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {repository.account_login && `${repository.account_login} · `}{reason} {onDate(repository.disconnected_at)}
    </span>
  </span>

  // Nothing to open without a scan, so nobody lands on an empty page.
  if (scans === 0) return <div className={rowClass}>{body}</div>
  return <Link to={withWorkspaceId(`/repositories/${repository.id}`, workspaceId)} className={cn(rowClass, 'no-underline transition-colors duration-[var(--motion-fast)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]')}>
    {body}
    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  </Link>
}

