import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { AlertCircle, LoaderCircle, Search } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useSlashFocus } from '@/components/use-slash-focus'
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

const STATE_KEYS = { open: 'pullRequestList.queue.state.open', merged: 'pullRequestList.queue.state.merged', closed: 'pullRequestList.queue.state.closed', all: 'pullRequestList.queue.state.all' } as const
const STATE_VALUES: ReviewRequestStateFilter[] = ['open', 'merged', 'closed', 'all']
const PAGE_SIZE = 50

type ReviewQueueProps = { repositoryId: string; defaultBranch: string; openCount: number; isImporting: boolean; lastSyncedAt: string | null }

export function ReviewQueue({ repositoryId, defaultBranch, openCount, isImporting, lastSyncedAt }: ReviewQueueProps) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((store) => store.selectedWorkspaceId)
  const [params, setParams] = useSearchParams()
  const paramState = params.get('state')
  const state = (STATE_VALUES.includes(paramState as ReviewRequestStateFilter) ? paramState : 'open') as ReviewRequestStateFilter
  const query = params.get('q') ?? ''
  const [shown, setShown] = useState(PAGE_SIZE)
  const filterRef = useRef<HTMLInputElement>(null)
  const { requests, isLoading, error, refetch } = useReviewRequests({ repositoryId, state })

  // The server imports in the background, so read the queue again when a sync finishes.
  useEffect(() => { void refetch() }, [isImporting, lastSyncedAt, refetch])

  useSlashFocus(filterRef)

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
    if (term) return <div className="flex flex-col items-center gap-2 py-12 text-center text-muted-foreground"><p className="[overflow-wrap:anywhere]">{t('pullRequestList.queue.noMatch', { query: query.trim() })}</p><Button variant="ghost" className="max-sm:h-11" onClick={() => { update('q', ''); filterRef.current?.focus() }}>{t('pullRequestList.queue.clearFilter')}</Button></div>
    if (isImporting) return <div role="status" className="mx-auto flex max-w-[48ch] flex-col items-center gap-1 py-12 text-center"><span className="flex items-center gap-2 text-[length:var(--type-md)]"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />{t('pullRequestList.queue.importing')}</span><span className="text-muted-foreground">{t('pullRequestList.queue.importingBody')}</span></div>
    if (state === 'open') return <div className="mx-auto flex max-w-[48ch] flex-col items-center gap-2 py-12 text-center"><p className="text-[length:var(--type-md)]">{t('pullRequestList.queue.noOpen')}</p><p className="text-muted-foreground">{t('pullRequestList.queue.noOpenBody')}</p><Button variant="ghost" className="max-sm:h-11" onClick={() => update('state', 'all')}>{t('pullRequestList.queue.showAll')}</Button></div>
    return <p className="py-12 text-center text-[length:var(--type-md)]">{state === 'all' ? t('pullRequestList.queue.noneYet') : t('pullRequestList.queue.noneState', { state })}</p>
  }

  const showLoading = useLoadingIndicator(isLoading)
  return <section aria-label={t('pullRequestList.queue.aria')}>
    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <ToggleGroup aria-label={t('pullRequestList.queue.stateAria')} spacing={0} value={[state]} onValueChange={(next) => { if (next[0]) update('state', next[0]) }} className="w-full rounded-[var(--radius-control)] border border-[var(--border-default)] p-0.5 max-sm:h-11 sm:w-fit">
        {STATE_VALUES.map((value) => <ToggleGroupItem key={value} value={value} className="h-9 flex-1 rounded-[var(--radius-item)] px-3 aria-pressed:bg-[var(--surface-selected)] sm:h-8 sm:flex-none">
          {t(STATE_KEYS[value])}{value === 'open' && <span className="text-muted-foreground tabular-nums">{openCount}<span className="sr-only"> {t('pullRequestList.queue.openSuffix')}</span></span>}
        </ToggleGroupItem>)}
      </ToggleGroup>
      <div className="relative w-full sm:max-w-80">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input ref={filterRef} type="search" aria-label={t('pullRequestList.queue.filterAria')} placeholder={t('pullRequestList.queue.filterPlaceholder')} value={query} onChange={(event) => update('q', event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') update('q', '') }} className="rounded-[var(--radius-control)] pl-9 max-sm:h-11 max-sm:text-base" />
      </div>
    </div>
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>{t('repositories.tryAgain')}</Button></AlertDescription></Alert>}
    <div aria-hidden="true" className={cn(requestColumns, 'h-8 items-center border-b border-[var(--border-subtle)] px-3 text-xs text-muted-foreground max-md:hidden')}>
      <span /><span>{t('pullRequestList.queue.columns.pr')}</span><span>{t('pullRequestList.queue.columns.checks')}</span><span>{t('pullRequestList.queue.columns.changes')}</span><span>{t('pullRequestList.queue.columns.updated')}</span><span />
    </div>
    {isLoading || showLoading
      ? <LoadingStatus visible={showLoading} label={t('pullRequestList.loading')}>{[0, 1, 2].map((item) => <div key={item} className={cn(requestColumns, 'min-h-16 items-center px-3 max-sm:px-1')}>
          <Skeleton className="size-4" /><span className="flex flex-col gap-1.5"><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-2/5" /></span>
          <Skeleton className="h-5 w-26 max-md:hidden" /><Skeleton className="h-3 w-24 max-md:hidden" /><Skeleton className="h-3 w-16 max-md:hidden" /><span className="max-md:hidden" />
        </div>)}</LoadingStatus>
      : visible.length === 0
        ? empty()
        : <>
            <ul aria-label={t('pullRequestList.queue.prAria')}>{page.map((request) => <li key={request.id}><ReviewRequestRow request={request} defaultBranch={defaultBranch} to={withWorkspaceId(`/repositories/${repositoryId}/${request.id}`, workspaceId)} /></li>)}</ul>
            {visible.length > shown && <div className="flex items-center gap-3 px-3 pt-4"><Button variant="outline" className="max-sm:h-11" onClick={() => setShown((count) => count + PAGE_SIZE)}>{t('pullRequestList.queue.showMore')}</Button><span className="text-xs text-muted-foreground">{t('pullRequestList.showing', { shown, total: visible.length })}</span></div>}
          </>}
  </section>
}
