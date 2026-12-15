import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { AlertCircle, LoaderCircle, Search } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ReviewRequestRow, requestColumns } from '@/components/review-request-row'
import { useReviewRequests } from '@/libs/repositories/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { cn } from '@/libs/utils'
import type { ReviewRequestStateFilter } from '@/libs/repositories'

const stateOptions: Array<{ value: ReviewRequestStateFilter; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'merged', label: 'Merged' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
]
const PAGE_SIZE = 50

type ReviewQueueProps = { repositoryId: string; defaultBranch: string; openCount: number; isImporting: boolean; lastSyncedAt: string | null }

export function ReviewQueue({ repositoryId, defaultBranch, openCount, isImporting, lastSyncedAt }: ReviewQueueProps) {
  const workspaceId = useWorkspaceStore((store) => store.selectedWorkspaceId)
  const [params, setParams] = useSearchParams()
  const paramState = params.get('state')
  const state = (stateOptions.some((option) => option.value === paramState) ? paramState : 'open') as ReviewRequestStateFilter
  const query = params.get('q') ?? ''
  const [shown, setShown] = useState(PAGE_SIZE)
  const filterRef = useRef<HTMLInputElement>(null)
  const { requests, isLoading, error, refetch } = useReviewRequests({ repositoryId, state })

  // The server imports in the background, so read the queue again when a sync finishes.
  useEffect(() => { void refetch() }, [isImporting, lastSyncedAt, refetch])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
      event.preventDefault()
      filterRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  function update(name: 'state' | 'q', value: string) {
    setShown(PAGE_SIZE)
    setParams((current) => {
      const next = new URLSearchParams(current)
      if (value && !(name === 'state' && value === 'open')) next.set(name, value); else next.delete(name)
      return next
    }, { replace: name === 'q' })
  }

  const term = query.trim().toLowerCase()
  const visible = !term ? requests : requests.filter((request) =>
    [request.title, request.author.login, request.sourceBranch, `#${request.number}`].some((value) => value.toLowerCase().includes(term)))
  const page = visible.slice(0, shown)

  const empty = () => {
    if (term) return <div className="flex flex-col items-center gap-2 py-12 text-center text-muted-foreground"><p className="[overflow-wrap:anywhere]">No pull requests match “{query.trim()}”.</p><Button variant="ghost" className="max-sm:h-11" onClick={() => { update('q', ''); filterRef.current?.focus() }}>Clear filter</Button></div>
    if (isImporting) return <div role="status" className="mx-auto flex max-w-[48ch] flex-col items-center gap-1 py-12 text-center"><span className="flex items-center gap-2 text-[length:var(--type-md)]"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />Importing pull requests…</span><span className="text-muted-foreground">They appear here as soon as the import finishes.</span></div>
    if (state === 'open') return <div className="mx-auto flex max-w-[48ch] flex-col items-center gap-2 py-12 text-center"><p className="text-[length:var(--type-md)]">No open pull requests</p><p className="text-muted-foreground">New pull requests in this repository appear here after they are opened or synced.</p><Button variant="ghost" className="max-sm:h-11" onClick={() => update('state', 'all')}>Show all pull requests</Button></div>
    return <p className="py-12 text-center text-[length:var(--type-md)]">{state === 'all' ? 'No pull requests yet' : `No ${state} pull requests`}</p>
  }

  return <section aria-label="Review queue">
    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <ToggleGroup aria-label="Pull request state" spacing={0} value={[state]} onValueChange={(next) => { if (next[0]) update('state', next[0]) }} className="w-full rounded-[var(--radius-control)] border border-[var(--border-default)] p-0.5 max-sm:h-11 sm:w-fit">
        {stateOptions.map((option) => <ToggleGroupItem key={option.value} value={option.value} className="h-9 flex-1 rounded-[var(--radius-item)] px-3 aria-pressed:bg-[var(--surface-selected)] sm:h-8 sm:flex-none">
          {option.label}{option.value === 'open' && <span className="text-muted-foreground tabular-nums">{openCount}<span className="sr-only"> open</span></span>}
        </ToggleGroupItem>)}
      </ToggleGroup>
      <div className="relative w-full sm:max-w-80">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input ref={filterRef} type="search" aria-label="Filter pull requests" placeholder="Filter by title, author or branch" value={query} onChange={(event) => update('q', event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') update('q', '') }} className="rounded-[var(--radius-control)] pl-9 max-sm:h-11 max-sm:text-base" />
      </div>
    </div>
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>Try again</Button></AlertDescription></Alert>}
    <div aria-hidden="true" className={cn(requestColumns, 'h-8 items-center border-b border-[var(--border-subtle)] px-3 text-xs text-muted-foreground max-md:hidden')}>
      <span /><span>Pull request</span><span>Checks</span><span>Changes</span><span>Updated</span><span />
    </div>
    {isLoading
      ? <LoadingStatus label="Loading pull requests">{[0, 1, 2].map((item) => <div key={item} className={cn(requestColumns, 'min-h-16 items-center px-3 max-sm:px-1')}>
          <Skeleton className="size-4" /><span className="flex flex-col gap-1.5"><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-2/5" /></span>
          <Skeleton className="h-5 w-26 max-md:hidden" /><Skeleton className="h-3 w-24 max-md:hidden" /><Skeleton className="h-3 w-16 max-md:hidden" /><span className="max-md:hidden" />
        </div>)}</LoadingStatus>
      : visible.length === 0
        ? empty()
        : <>
            <ul aria-label="Pull requests">{page.map((request) => <li key={request.id}><ReviewRequestRow request={request} defaultBranch={defaultBranch} to={withWorkspaceId(`/repositories/${repositoryId}/${request.id}`, workspaceId)} /></li>)}</ul>
            {visible.length > shown && <div className="flex items-center gap-3 px-3 pt-4"><Button variant="outline" className="max-sm:h-11" onClick={() => setShown((count) => count + PAGE_SIZE)}>Show 50 more</Button><span className="text-xs text-muted-foreground">{shown} of {visible.length}</span></div>}
          </>}
  </section>
}
