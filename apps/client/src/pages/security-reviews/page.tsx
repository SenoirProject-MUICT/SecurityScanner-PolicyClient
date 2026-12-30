import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { ListFilter, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { StateView } from '@/components/state-view/state-view'
import { AssigneeMenu } from '@/components/scan-reviews/assignee-menu'
import { ReviewEntry } from '@/components/scan-reviews/review-entry'
import { ReviewFilterSheet, type ReviewFilters } from '@/components/scan-reviews/review-filter-sheet'
import { compareText, formatCount } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { reviewTabs, severityLabel, isReviewSeverity, type ReviewTab } from '@/libs/scan-reviews/format'
import { useCompletedReviewCount, useReviewContext, useReviewers, useRiskTypes, useScanReviewActions, useScanReviewList } from '@/libs/scan-reviews/hooks'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { ScanReview } from '@/libs/scan-reviews/types'

export function SecurityReviewsPage() {
  const { t } = useTranslation('reviews')
  usePageBreadcrumb([{ label: t('securityReviews.title') }])
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const isMobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const tabs = reviewTabs()
  const actions = useScanReviewActions()
  const me = actions.currentUserId
  const paramTab = params.get('tab')
  const tab: ReviewTab = tabs.some((item) => item.value === paramTab) ? paramTab as ReviewTab : 'mine'
  const filters: ReviewFilters = { repo: params.get('repo') ?? '', reviewer: params.get('reviewer') ?? '', severity: params.get('severity') ?? '' }
  const [sheetOpen, setSheetOpen] = useState(false)

  const open = useScanReviewList('open')
  const done = useScanReviewList('completed', { enabled: tab === 'done' })
  const doneCount = useCompletedReviewCount()
  const { types } = useRiskTypes()
  const context = useReviewContext()
  const { reviewers, fewest, nameOf } = useReviewers(open.reviews)
  const { canManageRiskTypes } = useWorkspacePermissions()

  const source = tab === 'done' ? done : open
  const visible = useMemo(() => {
    const list = tab === 'mine' ? open.reviews.filter((review) => review.assignee_id === me) : source.reviews
    const matches = list.filter((review) => (!filters.repo || review.repository_id === filters.repo) && (!filters.reviewer || (tab === 'done' ? review.decided_by : review.assignee_id) === filters.reviewer) && (!filters.severity || review.suggested_severity === filters.severity))
    return [...matches].sort((a, b) => tab === 'done' ? compareText(b.decided_at ?? '', a.decided_at ?? '') : compareText(a.created_at, b.created_at))
  }, [tab, open.reviews, source.reviews, me, filters.repo, filters.reviewer, filters.severity])
  // Reviews of a disconnected repository wait outside these lists; one line says where.
  const holding = context.disconnected.filter((repo) => repo.open_review_count)
  const held = holding.reduce((sum, repo) => sum + (repo.open_review_count ?? 0), 0)
  const mineCount = open.reviews.filter((review) => review.assignee_id === me).length

  function update(next: Record<string, string>) {
    setParams((current) => {
      const merged = new URLSearchParams(current)
      for (const [key, value] of Object.entries(next)) { if (value && !(key === 'tab' && value === 'mine')) merged.set(key, value); else merged.delete(key) }
      return merged
    }, { replace: true })
  }
  function run(promise: Promise<unknown>, success: string) {
    promise.then(() => toast.success(success), (error: unknown) => toast.error(error instanceof Error ? error.message : t('securityReviews.updateFailed')))
  }
  const applied = [
    filters.repo && { key: 'repo', text: context.repositoryList.find((repo) => repo.id === filters.repo)?.name ?? 'Repository' },
    filters.reviewer && { key: 'reviewer', text: nameOf(filters.reviewer) },
    filters.severity && isReviewSeverity(filters.severity) && { key: 'severity', text: t('securityReviews.appliedSeverity', { severity: severityLabel[filters.severity].toLowerCase() }) },
  ].filter((item): item is { key: string; text: string } => Boolean(item))

  const loading = tab === 'mine' ? open.isLoading : source.isLoading
  const error = tab === 'done' ? done.error : open.error
  const incomplete = tab === 'done' ? done.incomplete : open.incomplete
  const retry = () => void (tab === 'done' ? done.refetch() : open.refetch())

  const showLoading = useLoadingIndicator(loading)
  return <MainPage>
    <MainPageHeader title={t('securityReviews.title')} description={t('securityReviews.description')}
      actions={<Button variant="outline" className="max-sm:h-11" nativeButton={false} render={<Link role="link" to={withWorkspaceId('/security-reviews/risk-types', workspaceId)} />}>{canManageRiskTypes ? t('securityReviews.manageRiskTypes') : t('securityReviews.riskTypes')}</Button>} />
    <Tabs value={tab} onValueChange={(value) => update({ tab: String(value) })}>
      <div className="mb-3 flex items-center justify-between gap-3 border-b">
        <TabsList variant="line" className="justify-start max-sm:min-w-0 max-sm:overflow-x-auto" aria-label={t('securityReviews.tabsAria')}>
          {tabs.map((item) => <TabsTrigger key={item.value} value={item.value} className="max-sm:gap-0 max-sm:group-data-[variant=line]/tabs-list:px-1.5">
            {item.label}
            {item.value === 'mine' && !open.isLoading && <span className={`ml-1 rounded-full px-1.5 py-0.5 font-mono text-xs max-sm:px-1 tabular-nums ${mineCount ? 'bg-[var(--warning-surface)] text-[var(--warning-text)]' : 'bg-muted text-muted-foreground'}`}>{mineCount}</span>}
            {item.value === 'open' && !open.isLoading && <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 font-mono text-xs max-sm:px-1 text-muted-foreground tabular-nums">{open.reviews.length}</span>}
            {item.value === 'done' && doneCount !== null && <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 font-mono text-xs max-sm:px-1 text-muted-foreground tabular-nums">{doneCount}</span>}
          </TabsTrigger>)}
        </TabsList>
        <Button variant="outline" size="sm" className="mb-1 max-sm:h-11 max-sm:min-w-11" onClick={() => setSheetOpen(true)}><ListFilter aria-hidden="true" className="size-4" /><span className="max-sm:sr-only">{t('securityReviews.filter')}</span>{applied.length > 0 && <span className="ml-1 font-mono text-xs">{applied.length}</span>}</Button>
      </div>
    </Tabs>

    {tab !== 'done' && held > 0 && <p className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t(held === 1 ? 'securityReviews.heldOne' : holding.length === 1 ? 'securityReviews.heldManyOne' : 'securityReviews.heldManyMany', { count: held })} <Link to={withWorkspaceId(holding.length === 1 ? `/repositories/${holding[0]!.id}?show=on-hold` : '/repositories?view=repositories&show=disconnected', workspaceId)} className="text-foreground underline underline-offset-2">{held === 1 ? t('securityReviews.viewIt') : t('securityReviews.viewThem')}</Link></p>}
    {tab === 'open' && reviewers.length > 0 && <div role="group" className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--type-sm)] text-muted-foreground" aria-label={t('securityReviews.openPerReviewer')}>
      <span>{t('securityReviews.openPerReviewer')}</span>
      {reviewers.map((reviewer) => <button key={reviewer.userId} type="button" aria-pressed={filters.reviewer === reviewer.userId} className="rounded-sm text-foreground underline-offset-2 hover:underline aria-pressed:font-semibold aria-pressed:underline max-sm:min-h-11" onClick={() => update({ reviewer: filters.reviewer === reviewer.userId ? '' : reviewer.userId })}>{t('securityReviews.perReviewerItem', { name: reviewer.name, you: reviewer.userId === me ? t('securityReviews.youSuffix') : '', count: reviewer.open })}</button>)}
    </div>}
    {applied.length > 0 && <div role="group" className="mb-2 flex flex-wrap items-center gap-2 text-[length:var(--type-sm)]" aria-label={t('securityReviews.appliedFiltersAria')}>
      {applied.map((item) => <button key={item.key} type="button" className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 hover:bg-muted max-sm:min-h-11" onClick={() => update({ [item.key]: '' })} aria-label={t('securityReviews.removeFilter', { text: item.text })}>{item.text}<X aria-hidden="true" className="size-3" /></button>)}
      <button type="button" className="text-muted-foreground underline underline-offset-2 max-sm:min-h-11" onClick={() => update({ repo: '', reviewer: '', severity: '' })}>{t('securityReviews.clearAll')}</button>
    </div>}

    {(loading || showLoading) ? <LoadingStatus visible={showLoading} label={t('securityReviews.loading')}>{[0, 1, 2].map((item) => <div key={item} className="border-b py-3.5"><Skeleton className="h-5 w-3/5" /><Skeleton className="mt-2 h-4 w-2/5" /><Skeleton className="mt-2 h-4 w-1/3" /></div>)}</LoadingStatus>
      : error && !visible.length ? <StateView kind="error" size="section" title={t('securityReviews.loadFailed')} description={error} action={{ label: t('securityReviews.tryAgain'), onClick: retry }} />
      : visible.length === 0 ? <EmptyState tab={tab} filtered={applied.length > 0} onAll={() => update({ tab: 'open' })} onClear={() => update({ repo: '', reviewer: '', severity: '' })} />
      : <section aria-label={tabs.find((item) => item.value === tab)?.label}>
        {incomplete && <p role="status" className="mb-2 text-[length:var(--type-sm)] text-muted-foreground">{t('securityReviews.incomplete', { count: formatCount(source.reviews.length) })}</p>}
        {error && <p role="alert" className="mb-2 text-[length:var(--type-sm)] text-[var(--danger-text)]">{t('securityReviews.refreshFailed')} <button type="button" className="underline" onClick={retry}>{t('securityReviews.tryAgain')}</button></p>}
        <div role="list" aria-label={t('securityReviews.title')}>{visible.map((review) => <div role="listitem" key={review.id}>{renderEntry(review)}</div>)}</div>
      </section>}

    <ReviewFilterSheet open={sheetOpen} onOpenChange={setSheetOpen} isMobile={isMobile} filters={filters} resultCount={visible.length}
      repositories={context.repositoryList.map((repo) => ({ value: repo.id, label: repo.name }))}
      reviewers={reviewers.map((reviewer) => ({ value: reviewer.userId, label: reviewer.name }))}
      onChange={(next) => update(next)} onClear={() => update({ repo: '', reviewer: '', severity: '' })} />
  </MainPage>

  function renderEntry(review: ScanReview) {
    const title = context.title(review)
    // The list shows the number after the title; the actions name the review in full.
    const named = review.pr_number != null ? `${title} #${review.pr_number}` : title
    return <ReviewEntry review={review} to={withWorkspaceId(`/security-reviews/${review.id}`, workspaceId)} title={title} repository={context.repositoryName(review)}
      assigneeName={(tab === 'done' ? review.decided_by : review.assignee_id) ? nameOf(tab === 'done' ? review.decided_by : review.assignee_id) : null} currentUserId={me} types={types}
      taking={actions.take.isPending} onTake={() => run(actions.take.mutateAsync(review.id), t('securityReviews.tookToast', { name: named }))}
      actions={<AssigneeMenu reviewers={reviewers} fewest={fewest} currentUserId={me} assigneeId={review.assignee_id} label={named} disabled={actions.assign.isPending}
        onAssign={(userId) => run(actions.assign.mutateAsync({ reviewId: review.id, userId }), t('securityReviews.reassignedToast', { name: nameOf(userId) }))} />} />
  }
}

function EmptyState({ tab, filtered, onAll, onClear }: { tab: ReviewTab; filtered: boolean; onAll: () => void; onClear: () => void }) {
  const { t } = useTranslation('reviews')
  if (filtered) return <StateView kind="no-results" size="section" title={t('securityReviews.empty.noMatchTitle')} description={t('securityReviews.empty.noMatchBody')} action={{ label: t('securityReviews.empty.clearFilters'), onClick: onClear }} />
  if (tab === 'mine') return <StateView kind="done" size="section" title={t('securityReviews.empty.mineTitle')} description={t('securityReviews.empty.mineBody')} action={{ label: t('securityReviews.empty.seeAllOpen'), onClick: onAll }} />
  if (tab === 'open') return <StateView kind="done" size="section" title={t('securityReviews.empty.openTitle')} description={t('securityReviews.empty.openBody')} />
  return <StateView kind="empty" size="section" title={t('securityReviews.empty.doneTitle')} description={t('securityReviews.empty.doneBody')} />
}
