import './policies.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { AlertCircle, ListFilter, Search, X } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { PullRequestEntry } from '@/components/pull-request-entry'
import { PullRequestFilterSheet } from '@/components/pull-request-filter-sheet'
import { StateView } from '@/components/state-view/state-view'
import { useSlashFocus } from '@/components/use-slash-focus'
import { compareNames } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useReviewRequests } from '@/libs/repositories/hooks'
import { CHECKS_FILTER_OPTIONS, EMPTY_FILTERS, applyFilters, groupPullRequests, readFilters, repositoryName, sheetFilterCount, writeFilters, type PullRequestFilters } from '@/libs/repositories/pull-request-groups'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

/** "Everything else" is folded after a few rows so the groups that need someone stay in view. */
const REST_FOLD = 5
const PAGE_SIZE = 50

/** `syncKey` changes whenever a repository finishes importing or its counts move, so the list reads again. */
type Props = { state: 'open' | 'merged'; linkedRepositoryIds: string[]; isImporting: boolean; syncKey: string
  /** Repository names two accounts share, shown and filtered in full. */
  sharedNames: ReadonlySet<string> }

export function AllPullRequests({ state, linkedRepositoryIds, isImporting, syncKey, sharedNames }: Props) {
  const workspaceId = useWorkspaceStore((store) => store.selectedWorkspaceId)
  const isMobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => readFilters(params), [params])
  const [sheetOpen, setSheetOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [shown, setShown] = useState(PAGE_SIZE)
  const searchRef = useRef<HTMLInputElement>(null)
  const { requests: all, isLoading, error, refetch } = useReviewRequests({ repositoryId: null, state })
  // Imports run on the server after a repository is linked; the connection query polls, this list follows it.
  useEffect(() => { void refetch() }, [syncKey, refetch])
  useSlashFocus(searchRef)

  const linked = useMemo(() => all.filter((request) => linkedRepositoryIds.includes(request.repositoryId)), [all, linkedRepositoryIds])
  const repositories = useMemo(() => [...new Set(linked.map((request) => repositoryName(request, sharedNames)))].sort(compareNames), [linked, sharedNames])
  const authors = useMemo(() => [...new Set(linked.map((request) => request.author.login))].sort(compareNames), [linked])
  const visible = useMemo(() => applyFilters(linked, filters, sharedNames), [linked, filters, sharedNames])
  const groups = useMemo(() => state === 'open' ? groupPullRequests(visible) : [], [state, visible])
  const filterCount = sheetFilterCount(filters)
  const isFiltered = filterCount > 0 || Boolean(filters.query.trim())

  function change(next: PullRequestFilters, options?: { replace?: boolean }) {
    setExpanded(false)
    setShown(PAGE_SIZE)
    setParams((current) => writeFilters(new URLSearchParams(current), next), { replace: options?.replace })
  }
  const link = (request: { repositoryId: string; id: string }) => withWorkspaceId(`/repositories/${request.repositoryId}/${request.id}`, workspaceId)
  const checksLabel = CHECKS_FILTER_OPTIONS.find((option) => option.value === filters.checks)?.label

  const chip = (key: string, label: string, remove: string, onRemove: () => void) => <button key={key} type="button" className="library-applied-chip" aria-label={remove} onClick={onRemove}><span>{label}</span><X aria-hidden="true" /></button>

  return <div>
    <div className="mb-3 flex items-center gap-2">
      <div className="relative min-w-0 flex-1 sm:max-w-80">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input ref={searchRef} type="search" aria-label="Search pull requests" placeholder="Search pull requests" value={filters.query} onChange={(event) => change({ ...filters, query: event.target.value }, { replace: true })} onKeyDown={(event) => { if (event.key === 'Escape') change({ ...filters, query: '' }, { replace: true }) }} className="rounded-[var(--radius-control)] pl-9 max-sm:h-11 max-sm:text-base" />
      </div>
      <Button type="button" variant="outline" className={`library-filter-button${filterCount > 0 ? ' is-filtered' : ''} max-sm:h-11`} aria-haspopup="dialog" aria-expanded={sheetOpen} onClick={() => setSheetOpen(true)}>
        <ListFilter aria-hidden="true" /><span>Filters</span>
        {filterCount > 0 && <span className="library-filter-badge" aria-label={`${filterCount} applied`}>{filterCount}</span>}
      </Button>
    </div>
    {isFiltered && <div role="group" aria-label="Applied filters" className="library-applied mb-4">
      <span className="library-applied-count">{visible.length} of {linked.length}</span>
      {filters.repos.map((name) => chip(`r-${name}`, name, `Remove repository filter ${name}`, () => change({ ...filters, repos: filters.repos.filter((item) => item !== name) })))}
      {filters.checks && chip('checks', `Checks: ${checksLabel}`, 'Remove checks filter', () => change({ ...filters, checks: '' }))}
      {filters.authors.map((login) => chip(`a-${login}`, login, `Remove author filter ${login}`, () => change({ ...filters, authors: filters.authors.filter((item) => item !== login) })))}
      {filters.hideDrafts && chip('drafts', 'Hiding drafts', 'Show drafts again', () => change({ ...filters, hideDrafts: false }))}
      {filters.query.trim() && chip('q', `“${filters.query.trim()}”`, 'Remove search', () => change({ ...filters, query: '' }, { replace: true }))}
      <button type="button" className="library-applied-clear" onClick={() => change(EMPTY_FILTERS)}>Clear all</button>
    </div>}
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>Try again</Button></AlertDescription></Alert>}
    <section aria-label="Pull requests">
      {isLoading
        ? <LoadingStatus label="Loading pull requests">{[0, 1, 2, 3].map((item) => <div key={item} className="flex min-h-16 flex-col justify-center gap-1.5 px-3 py-3 max-sm:px-1"><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-4/5" /></div>)}</LoadingStatus>
        : visible.length === 0
          ? isFiltered
            ? <StateView kind="no-results" size="section" title="No pull requests match these filters." description="Remove a filter or search for something else." action={{ label: 'Clear all', onClick: () => change(EMPTY_FILTERS) }} />
            : isImporting
              ? <StateView kind="empty" size="section" title="Importing pull requests" description="They appear here as soon as the import finishes." />
              : <StateView kind="done" size="section" title={state === 'open' ? 'No open pull requests' : 'No merged pull requests'} description={state === 'open' ? 'New pull requests in your linked repositories appear here after they are opened or synced.' : 'Pull requests that are merged show up here.'} />
          : state === 'merged'
            ? <>
                <ul>{visible.slice(0, shown).map((request) => <li key={request.id}><PullRequestEntry request={request} repository={repositoryName(request, sharedNames)} to={link(request)} /></li>)}</ul>
                {visible.length > shown && <div className="flex items-center gap-3 px-3 pt-4"><Button variant="outline" className="max-sm:h-11" onClick={() => setShown((count) => count + PAGE_SIZE)}>Show 50 more</Button><span className="text-xs text-muted-foreground">{shown} of {visible.length}</span></div>}
              </>
            : groups.map((group) => {
                const fold = group.id === 'rest' && !expanded && !isFiltered && group.requests.length > REST_FOLD
                const rows = fold ? group.requests.slice(0, REST_FOLD) : group.requests
                return <div key={group.id} role="group" aria-labelledby={`pr-group-${group.id}`} className="mb-6">
                  <h2 id={`pr-group-${group.id}`} className="mb-1 flex items-baseline gap-2 px-3 text-[length:var(--type-sm)] font-medium max-sm:px-1">{group.label}<span className="font-normal text-muted-foreground tabular-nums">{group.requests.length}</span></h2>
                  <ul>{rows.map((request) => <li key={request.id}><PullRequestEntry request={request} repository={repositoryName(request, sharedNames)} to={link(request)} /></li>)}</ul>
                  {fold && <div className="flex items-center gap-3 px-3 pt-2 max-sm:px-1"><Button variant="outline" className="max-sm:h-11" onClick={() => setExpanded(true)}>Show {group.requests.length - REST_FOLD} more</Button><span className="text-xs text-muted-foreground">Showing {REST_FOLD} of {group.requests.length}</span></div>}
                </div>
              })}
    </section>
    <PullRequestFilterSheet open={sheetOpen} onOpenChange={setSheetOpen} isMobile={isMobile} filters={filters} repositories={repositories} authors={authors} resultCount={visible.length} onChange={(next) => change(next)} />
  </div>
}
