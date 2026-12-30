import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { gapSentence } from '@/libs/disconnected-history/format'
import { HISTORY_PAGE_SIZE, useScanHistory } from '@/libs/disconnected-history/hooks'
import type { OutcomeFilter } from '@/libs/disconnected-history/types'
import type { RepositoryGap } from '@/libs/repositories/types'
import { useReviewers, useRiskTypes } from '@/libs/scan-reviews/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canReviewScans } from '@/libs/workspaces/permissions'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { ScanHistoryEntry } from './scan-history-entry'

const filterParam = { 'on-hold': 'open', open: 'open', reviewed: 'completed' } as const

/**
 * A repository's kept scans, newest first. `onHold`: the repository is disconnected, so an undecided
 * review waits instead of being open. `gap`: when it was last not connected, written into the list.
 */
export function ScanHistory({ repositoryId, onHold, emptyDescription, gap }: { repositoryId: string; onHold: boolean; emptyDescription: string; gap?: RepositoryGap | null }) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { role } = useWorkspaceRole()
  const canSeeReviews = canReviewScans(role)
  // Read before the role is known, so the filtered list is asked for once; the server refuses a reviewer.
  const show = params.get('show') ?? ''
  const outcome: OutcomeFilter | null = (!role || canSeeReviews) && Object.hasOwn(filterParam, show) ? filterParam[show as keyof typeof filterParam] : null
  const history = useScanHistory(repositoryId, outcome)
  const { types } = useRiskTypes({ enabled: canSeeReviews })
  const { nameOf } = useReviewers([])

  const setShow = (value: string) => setParams((current) => {
    const next = new URLSearchParams(current)
    if (value === 'all') next.delete('show'); else next.set('show', value)
    return next
  }, { replace: true })

  const openValue = onHold ? 'on-hold' : 'open'
  const options = [
    { value: 'all', label: t('scanHistory.filters.all'), count: history.counts?.total },
    { value: 'reviewed', label: t('scanHistory.filters.reviewed'), count: history.counts?.completed },
    { value: openValue, label: onHold ? t('scanHistory.filters.onHold') : t('scanHistory.filters.open'), count: history.counts?.open },
  ]
  const total = outcome === 'open' ? history.counts?.open : outcome === 'completed' ? history.counts?.completed : history.counts?.total
  const shown = history.scans.length
  const hasMore = history.hasMore && (total == null || shown < total)
  const next = total == null ? HISTORY_PAGE_SIZE : Math.min(HISTORY_PAGE_SIZE, total - shown)

  // Above the newest scan from before the gap, so a quiet time doesn't look like a clean one.
  const beforeGap = gap ? history.scans.findIndex((scan) => Date.parse(scan.created_at) < Date.parse(gap.startedAt)) : -1

  const showLoading = useLoadingIndicator(history.isLoading)
  if (history.isLoading || showLoading) return <LoadingStatus visible={showLoading} label={t('scanHistory.loading')}>{[0, 1, 2].map((item) => <div key={item} className="border-b py-3.5"><Skeleton className="h-5 w-3/5" /><Skeleton className="mt-2 h-4 w-2/5" /><Skeleton className="mt-2 h-4 w-1/3" /></div>)}</LoadingStatus>
  if (history.error && !shown) return <StateView kind="error" size="section" title={t('scanHistory.loadFailed')} description={t('scanHistory.loadFailedBody')} action={{ label: t('repositories.tryAgain'), onClick: history.refetch }} />
  if (!shown && !outcome) return <StateView kind="empty" size="section" title={t('scanHistory.noneKept')} description={emptyDescription} action={{ label: t('repositories.backToRepository'), onClick: () => void navigate(withWorkspaceId('/repositories', workspaceId)) }} />

  return <>
    {canSeeReviews && history.counts && <ToggleGroup aria-label={t('scanHistory.showAria')} spacing={0} value={[show && Object.hasOwn(filterParam, show) ? show : 'all']} onValueChange={(value) => { if (value[0]) setShow(value[0]) }} className="mb-2 w-full rounded-[var(--radius-control)] border border-[var(--border-default)] p-0.5 max-sm:h-12 max-sm:gap-1.5 sm:w-fit">
      {options.map((option) => <ToggleGroupItem key={option.value} value={option.value} className="h-9 flex-1 gap-1.5 rounded-[var(--radius-item)] px-3 aria-pressed:bg-[var(--surface-selected)] max-sm:h-11 sm:h-8 sm:flex-none">
        {option.label}<span className="text-muted-foreground tabular-nums">{option.count}</span>
      </ToggleGroupItem>)}
    </ToggleGroup>}
    {history.error && <StateNotice kind="error" message={t('scanHistory.refreshFailed')} action={{ label: t('repositories.tryAgain'), onClick: history.hasMore ? history.loadMore : history.refetch }} className="mb-2" />}
    {!shown ? <StateView kind="no-results" size="section" title={outcome === 'open' ? (onHold ? t('scanHistory.empty.onHold') : t('scanHistory.empty.open')) : t('scanHistory.empty.reviewed')} description={t('scanHistory.empty.body')} action={{ label: t('scanHistory.showAll'), onClick: () => setShow('all') }} />
      : <div role="list" aria-label={t('scanHistory.scansAria')}>{history.scans.map((scan, index) => <Fragment key={scan.id}>
        {gap && index === beforeGap && <div role="listitem" className="border-b py-3 text-[length:var(--type-sm)] text-muted-foreground">{gapSentence(gap)}</div>}
        <div role="listitem">
          <ScanHistoryEntry scan={scan} onHold={onHold} types={types} nameOf={nameOf}
            to={withWorkspaceId(scan.review ? `/security-reviews/${scan.review.review_id}` : `/repositories/${repositoryId}/scans/${scan.id}`, workspaceId)} />
        </div>
      </Fragment>)}</div>}
    {hasMore && <div className="flex flex-wrap items-center gap-3 pt-4">
      <Button variant="outline" className="max-sm:h-11" disabled={history.isLoadingMore} focusableWhenDisabled onClick={history.loadMore}>{t('scanHistory.showMore', { count: next })}</Button>
      {total != null && <span className="text-xs text-muted-foreground">{t('scanHistory.showing', { shown, total })}</span>}
    </div>}
  </>
}
