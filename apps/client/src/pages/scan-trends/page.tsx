import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { ListFilter, X } from 'lucide-react'
import { useSearchParams } from 'react-router'
import { DateRangeControl } from '@/components/date-range-control'
import { rowStatus } from '@/components/scanner/scanner-copy'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { dayStart, DEFAULT_CHART_RANGE } from '@/libs/dates'
import { useDateRangeParams } from '@/libs/dates/use-date-range-params'
import { apiHistoryRepository } from '@/libs/disconnected-history/api'
import { compareNames, formatLongDayMonthYear } from '@/libs/format'
import { useDisconnectedRepositories } from '@/libs/disconnected-history/hooks'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useRepositoryConnections } from '@/libs/repositories/hooks'
import { useScannerStatuses } from '@/libs/scanner/hooks'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canReviewScans, canSetUpScanner } from '@/libs/workspaces/permissions'
import { TrendsCharts, TrendsLoading } from './charts'
import { production, quantity, type RepositoryOption, useScanTrends } from './data'
import './page.css'

const REPOSITORY_LIMIT = 100
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

export function ScanTrendsPage() {
  const { t } = useTranslation('reviews')
  const { workspaces, selectedWorkspaceId: workspaceId } = useWorkspaces()
  const workspace = workspaces.find((row) => row.id === workspaceId)
  const showReviews = canReviewScans(workspace?.role)
  const { selection, resolved, now, setSelection } = useDateRangeParams()
  const [params, setParams] = useSearchParams()
  const [filterOpen, setFilterOpen] = useState(false)
  const [draft, setDraft] = useState<string[]>([])
  const mobile = useIsMobile()
  const repositoryParams = params.getAll('repository').filter(Boolean)
  const ids = [...new Set(production ? repositoryParams.filter((value) => uuid.test(value)).map((value) => value.toLowerCase()) : repositoryParams)]
    .sort().slice(0, REPOSITORY_LIMIT)
  const risk = params.get('risk') || null
  const connected = useRepositoryConnections()
  const disconnected = useDisconnectedRepositories({ enabled: Boolean(workspace) })
  const connectedOptions = connected.connections.flatMap(({ repositories }) => repositories
    .filter(({ isLinked }) => isLinked).map(({ id, name }) => ({ id, name })))
  const options = new Map<string, RepositoryOption>([
    ...disconnected.repositories.map(({ id, name }) => [id, { id, name, disconnected: true }] as const),
    ...connectedOptions.map((repo) => [repo.id, repo] as const),
  ])
  const request = {
    workspaceId,
    range: resolved,
    reviews: showReviews,
    repositories: [...options.values()],
    repositoriesReady: !connected.isLoading && !disconnected.isLoading,
  }
  const query = useScanTrends({ ...request, ids, enabled: Boolean(workspace) })
  const unfiltered = useScanTrends({ ...request, ids: [], enabled: Boolean(workspace && filterOpen && ids.length) })
  const data = query.data
  const filterCounts = (ids.length ? unfiltered.data : data)?.repositories
  for (const repo of [...(filterCounts ?? []), ...(data?.repositories ?? [])]) {
    if (!options.has(repo.repository_id)) options.set(repo.repository_id, {
      id: repo.repository_id, name: repo.repository_name, disconnected: repo.disconnected,
    })
  }
  const repositoryName = (id: string) => options.get(id)?.name ?? (production ? t('repositories.title') : id)
  const noResults = Boolean(data && !data.results.total && !data.results.untrusted_count && !data.range.before_workspace_start)
  const needsHistory = production && noResults && !ids.length
    && !data?.results.previous?.total && !data?.results.previous?.untrusted_count
  const history = useQuery({
    queryKey: ['scan-trends-history', workspaceId, connectedOptions.map(({ id }) => id), disconnected.repositories.map(({ id, scan_count }) => [id, scan_count])],
    enabled: Boolean(needsHistory && connected.known && !disconnected.isLoading && !disconnected.error),
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (disconnected.repositories.some(({ scan_count }) => scan_count > 0)) return true
      // Only needed for an empty window. Stop when there is evidence of any retained history.
      for (const { id } of connectedOptions) {
        if (signal.aborted) return undefined
        if ((await apiHistoryRepository.counts(workspaceId, id)).total > 0) return true
      }
      return false
    },
  })
  const checkingHistory = needsHistory && (connected.isLoading || disconnected.isLoading || history.isLoading)
  const emptyWorkspace = noResults && !ids.length && (data?.mockHasHistory === false || history.data === false)
  const started = data && dayStart(data.range.workspace_started_date)
  const when = resolved.label === resolved.sub ? resolved.label : `${resolved.label}, ${resolved.sub}`
  const setRepositories = (next: string[]) => setParams((current) => {
    const updated = new URLSearchParams(current)
    updated.delete('repository')
    for (const id of next.sort()) updated.append('repository', id)
    return updated
  })
  const setRisk = (next: string | null) => setParams((current) => {
    const updated = new URLSearchParams(current)
    if (next) updated.set('risk', next)
    else updated.delete('risk')
    return updated
  })
  const filterOptions = [...options.values()].sort((a, b) => compareNames(a.name, b.name))
  const counts = new Map(filterCounts?.map((repo) => [repo.repository_id, repo.total]))
  const scannerStatuses = useScannerStatuses(filterOpen && filterCounts
    ? connectedOptions.filter(({ id }) => !counts.get(id))
    : [])
  const selectedTotal = (draft.length ? draft : filterOptions.map(({ id }) => id)).reduce((total, id) => total + (counts.get(id) ?? 0), 0)

  return <div className="scan-trends-page">
    <header className="trends-header">
      <h1>{t('scanTrends.title')}</h1>
      {!emptyWorkspace && <div className="trends-controls">
        <DateRangeControl value={selection} onChange={setSelection} minDay={data?.range.workspace_started_date} now={now} />
        {!(data && data.results.total < 10 && options.size === 1 && !ids.length) && <Sheet open={filterOpen} onOpenChange={(open) => {
          if (open) setDraft(ids)
          setFilterOpen(open)
        }}>
          <SheetTrigger className="trends-filter-trigger"><ListFilter aria-hidden="true" />{t('scanTrends.filter')}</SheetTrigger>
          <SheetContent side={mobile ? 'bottom' : 'right'} className="trends-filter-sheet">
            {mobile && <SheetGrab onDismiss={() => setFilterOpen(false)} />}
            <SheetTitle>{t('scanTrends.filterTitle')}</SheetTitle>
            <SheetDescription className="sr-only">{t('scanTrends.filterDescription')}</SheetDescription>
            <fieldset>
              <legend>{t('repositories.title')}</legend>
              {filterOptions.map(({ id, name, disconnected: isDisconnected }) => {
                const scanner = scannerStatuses.get(id)
                const noScanner = scanner && typeof scanner !== 'string' && scanner.status === 'not_set_up'
                const isSelected = draft.includes(id)
                const disabled = !isSelected && (noScanner || draft.length >= REPOSITORY_LIMIT)
                return <label key={id}>
                  <input type="checkbox" checked={isSelected} disabled={disabled}
                    onChange={(event) => setDraft(event.target.checked ? [...draft, id] : draft.filter((value) => value !== id))} />
                  <span>{name}{isDisconnected && <small>{t('repositories.connections.disconnected')}</small>}</span>
                  {noScanner ? <span className="trends-option-count">{rowStatus(scanner, t).label}</span>
                    : filterCounts && <span className="trends-option-count">{quantity(counts.get(id) ?? 0, 'scan')}</span>}
                </label>
              })}
              {!filterOptions.length && <p>{connected.isLoading || disconnected.isLoading ? t('scanTrends.loadingRepos') : t('scanTrends.noRepos')}</p>}
            </fieldset>
            <div className="trends-filter-actions">
              <Button variant="outline" onClick={() => setDraft([])}>{t('scanTrends.clear')}</Button>
              <Button onClick={() => { setRepositories([...draft]); setFilterOpen(false) }}>
                {filterCounts ? t('scanTrends.showCount', { count: quantity(selectedTotal, 'scan') }) : t('scanTrends.showResults')}
              </Button>
            </div>
          </SheetContent>
        </Sheet>}
      </div>}
    </header>
    {ids.length > 0 && <div className="trends-applied">
      {ids.map((id) => <button key={id} type="button" aria-label={t('scanTrends.removeRepo', { name: repositoryName(id) })}
        onClick={() => setRepositories(ids.filter((value) => value !== id))}>{repositoryName(id)}<X /></button>)}
      <button className="trends-clear" type="button" onClick={() => setRepositories([])}>{t('securityReviews.clearAll')}</button>
    </div>}
    {((!data && query.isPending) || checkingHistory) && <TrendsLoading showReviews={showReviews} />}
    {!data && query.isError && <StateView headingLevel={2} kind="error" title={t('scanTrends.loadFailed')}
      description={t('scanTrends.loadFailedBody')} action={{ label: t('repositories.tryAgain'), onClick: () => void query.refetch() }} />}
    {data && query.isError && <StateNotice kind="error" message={t('scanTrends.loadFailedNotice')}
      action={{ label: t('repositories.tryAgain'), onClick: () => void query.refetch() }} />}
    {data && !checkingHistory && (data.range.before_workspace_start
      ? <StateView headingLevel={2} kind="no-results" title={t('scanTrends.beforeStart')}
        description={started ? t('scanTrends.startedOn', { workspace: workspace?.name ?? t('scanTrends.thisWorkspace'), date: formatLongDayMonthYear(started) }) : undefined}
        action={{ label: t('scanTrends.showLast30'), onClick: () => setSelection(DEFAULT_CHART_RANGE) }} />
      : emptyWorkspace
        ? <StateView headingLevel={2} kind="empty" title={t('scanTrends.emptyTitle')} description={t('scanTrends.emptyBody')}
          action={canSetUpScanner(workspace?.role) ? { label: t('scanTrends.addScanner'), href: withWorkspaceId('/repositories', workspaceId) } : undefined} />
        : noResults && ids.length
          ? <StateView headingLevel={2} kind="no-results" title={t('scanTrends.noMatchTitle')}
            description={ids.length === 1 ? t('scanTrends.noMatchOne', { repository: repositoryName(ids[0]) }) : t('scanTrends.noMatchMany')}
            action={{ label: t('scanTrends.showAllRepos'), onClick: () => setRepositories([]) }} />
          : noResults
            ? <StateView headingLevel={2} kind="no-results" title={t('scanTrends.noDates')} description={t('scanTrends.noDatesBody', { when })}
              action={{ label: t('scanTrends.showLast30'), onClick: () => setSelection(DEFAULT_CHART_RANGE) }} />
            : <TrendsCharts data={data} now={now} workspaceId={workspaceId} risk={risk} setRisk={setRisk} showReviews={showReviews} />)}
  </div>
}
