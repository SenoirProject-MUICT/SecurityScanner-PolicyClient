import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { Link, useParams } from 'react-router'
import { ArrowUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { PageHeading } from '@/components/page-heading'
import { DeletedHistory } from '@/components/scan-history/deleted-history'
import { ReviewRecord } from '@/components/scan-history/review-record'
import { StateView } from '@/components/state-view/state-view'
import { GithubDelivery } from '@/components/scan-reviews/github-delivery'
import { ReviewEvidence } from '@/components/scan-reviews/review-evidence'
import { ReviewForm } from '@/components/scan-reviews/review-form'
import { SafeBlocked } from '@/components/scan-reviews/safe-blocked'
import { ApiError } from '@/libs/api/client'
import { compareText } from '@/libs/format'
import { useHistoryDeletion } from '@/libs/history-deletion/hooks'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { formatRelative, shortSha } from '@/libs/repositories/format'
import { eventText } from '@/libs/scan-reviews/format'
import { useReviewApproval, useReviewContext, useReviewFiles, useReviewers, useRiskTypes, useScanReview, useScanReviewActions, useScanReviewList } from '@/libs/scan-reviews/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useOutdatedWorkflow } from '@/libs/scanner/hooks'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function SecurityReviewPage() {
  const { t } = useTranslation('reviews')
  const { reviewId = '' } = useParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const isMobile = useIsMobile()
  const [sheetOpen, setSheetOpen] = useState(false)
  const detail = useScanReview(reviewId)
  const approval = useReviewApproval(reviewId)
  const { types } = useRiskTypes()
  const context = useReviewContext()
  const open = useScanReviewList('open')
  const { nameOf } = useReviewers(open.reviews)
  const actions = useScanReviewActions()
  const review = detail.review
  // A review that isn't there may have gone with its repository's history. A cached copy of it can
  // still be here, so this asks on the server's answer alone.
  const deleted = useHistoryDeletion(detail.errorStatus === 404 ? { reviewId } : null)
  const files = useReviewFiles(reviewId, review?.repository_disconnected_at ? [] : [...new Set(detail.findings.map((finding) => finding.path))])
  // Breadcrumb steps get the workspace prefix from the shell; direct links need it added here.
  const queuePath = '/security-reviews'
  const queueHref = withWorkspaceId(queuePath, workspaceId)
  const title = review ? context.title(review) : t('securityReviews.reviewFallback')
  const outdatedWorkflow = useOutdatedWorkflow(context.repositoryList.find((repo) => repo.id === review?.repository_id) ?? null)
  // A disconnected repository's review is part of that repository's history.
  const gone = review?.repository_disconnected_at ? context.disconnected.find((repo) => repo.id === review.repository_id) ?? null : null
  usePageBreadcrumb(deleted.deletion
    ? [{ label: t('securityReviews.title'), to: queuePath }, { label: t('securityReviews.reviewFallback') }]
    : review?.repository_disconnected_at
    ? [{ label: t('securityReviews.repository'), to: '/repositories' }, { label: gone?.name ?? t('securityReviews.repository'), to: `/repositories/${review.repository_id}` }, { label: review.pr_number != null ? `#${review.pr_number}` : t('securityReviews.reviewFallback') }]
    : [{ label: t('securityReviews.title'), to: queuePath }, detail.isLoading ? { label: t('securityReviews.reviewFallback'), pending: true } : { label: review ? `${title}${review.pr_number != null ? ` #${review.pr_number}` : ''}` : t('securityReviews.reviewFallback') }])
  // The scan this visit started on. A later one resets the form, so nothing chosen for it is saved unread.
  const [opened, setOpened] = useState<{ id: string; scan: string } | null>(null)
  if (review && opened?.id !== review.id) setOpened({ id: review.id, scan: review.scan_run_id })

  // The saved decision the form was filled from. It follows the review until this person changes something:
  // someone else's save must not replace what they chose.
  const [filled, setFilled] = useState({ visit: '', revision: 0, touched: false })
  const visit = review ? `${review.id}-${review.scan_run_id}` : ''
  if (review && (filled.visit !== visit || (filled.revision !== review.revision && (!filled.touched || review.decided_by === actions.currentUserId)))) setFilled({ visit, revision: review.revision, touched: false })
  const setTouched = (touched: boolean) => setFilled((current) => current.touched === touched ? current : { ...current, touched })

  // A record names its account, so it waits for that list instead of correcting itself on screen.
  const loading = Boolean(detail.isLoading || deleted.isLoading || (review?.repository_disconnected_at && (context.disconnectedLoading || context.connectionsLoading)))
  const showLoading = useLoadingIndicator(loading)
  if (loading || showLoading) return <div className="w-full"><PageHeading title={<Skeleton aria-hidden="true" className="h-7 w-72 max-w-full" />} description={<Skeleton aria-hidden="true" className="h-4 w-80 max-w-full" />} />
    <LoadingStatus visible={showLoading} label={t('securityReviews.loading')}><div className="grid gap-9 lg:grid-cols-[minmax(0,1fr)_440px]"><div><Skeleton className="h-6 w-64" /><Skeleton className="mt-4 h-40 w-full" /></div><Skeleton className="h-96 w-full" /></div></LoadingStatus></div>
  if (deleted.deletion) return <DeletedHistory deletion={deleted.deletion} />
  if (!review) {
    const forbidden = detail.errorStatus === 403
    return <div className="w-full">{detail.errorStatus === 404 ? <StateView kind="not-found" title={t('securityReviews.notFoundTitle')} description={t('securityReviews.notFoundBody')} action={{ label: t('securityReviews.backToReviews'), href: queueHref }} />
      : forbidden ? <StateView kind="no-access" title={t('securityReviews.noAccessTitle')} description={t('securityReviews.noAccessBody')} action={{ label: t('securityReviews.backToOverview'), href: withWorkspaceId('/', workspaceId) }} />
      : <StateView kind="error" title={t('securityReviews.loadFailed')} description={detail.error || t('securityReviews.genericError')} action={{ label: t('securityReviews.tryAgain'), onClick: detail.refetch }} secondaryAction={{ label: t('securityReviews.backToReviews'), href: queueHref }} />}</div>
  }

  if (review.repository_disconnected_at) return <ReviewRecord review={review} detail={detail} repository={gone} connections={context.knownConnections} nameOf={nameOf} />

  const request = context.requestOf(review)
  const carried = detail.events.some((event) => event.kind === 'carried_over')
  const superseded = Boolean(review.superseded_at)
  const done = Boolean(review.decided_at)
  const me = actions.currentUserId
  const movedOn = opened?.id === review.id && opened.scan !== review.scan_run_id
  const othersSaved = filled.visit === visit && filled.revision !== review.revision
  // An error about an older scan is answered by the notice above the fresh form, and a save refused over
  // someone else's decision by the notice about it.
  const conflict = actions.save.error instanceof ApiError && actions.save.error.status === 409
  const saveError = actions.save.error && actions.save.variables?.input.scan_run_id === review.scan_run_id && !(conflict && othersSaved) ? { message: actions.save.error instanceof Error ? actions.save.error.message : t('securityReviews.saveFailed'), conflict } : null
  // What was typed gives way to the saved decision, and with it any refusal of what was typed.
  const showSaved = () => { if (actions.save.isError) actions.save.reset(); setTouched(false) }
  const safeBlocked = approval.data?.reason ? <SafeBlocked approval={approval.data} requestId={request?.id ?? null} nameOf={nameOf} /> : null
  const form = <ReviewForm safeBlocked={safeBlocked} key={`${review.id}-${filled.revision}-${review.scan_run_id}`} onTouched={() => setTouched(true)} review={review} types={types} suggestedSeverity={detail.suggestedSeverity} saving={actions.save.isPending} error={saveError}
    onReload={() => { showSaved(); detail.refetch() }}
    onSave={(input) => actions.save.mutate({ reviewId: review.id, input }, { onSuccess: () => { toast.success(done ? t('securityReviews.saved.updated') : t('securityReviews.saved.saved')); setSheetOpen(false) } })} />
  const notices = <>
    {movedOn && <p role="alert" className="mb-4 text-[length:var(--type-sm)] text-[var(--danger-text)]">{t('securityReviews.notices.movedOn')}</p>}
    {othersSaved && <p role="alert" className="mb-4 text-[length:var(--type-sm)] text-[var(--danger-text)]">{t('securityReviews.notices.othersSaved', { name: nameOf(review.decided_by) })} <button type="button" className="underline max-sm:-my-3.5 max-sm:inline-block max-sm:py-3.5" onClick={showSaved}>{t('securityReviews.notices.showTheirs')}</button></p>}
    {carried && done && <p className="mb-4 text-[length:var(--type-sm)] text-muted-foreground">{review.decision === 'safe' ? t('securityReviews.notices.carriedSafe') : t('securityReviews.notices.carriedOther')}</p>}
    {done && review.decided_by && <p className="mb-4 text-[length:var(--type-sm)] text-muted-foreground">{t('securityReviews.notices.decidedBy', { name: nameOf(review.decided_by), when: review.decided_at ? formatRelative(review.decided_at) : '', edits: review.revision > 1 ? t(review.revision === 2 ? 'securityReviews.notices.editedOnce' : 'securityReviews.notices.editedTimes', { count: review.revision - 1 }) : '' })}</p>}
  </>

  const delivery = (className: string) => <GithubDelivery review={review} stalled={detail.deliveryStalled} outdatedWorkflow={outdatedWorkflow} className={className}
    updatePath={withWorkspaceId(`/repositories/${review.repository_id}/scanner-setup`, workspaceId)}
    retrying={actions.sendToGithub.isPending} onRetry={() => actions.sendToGithub.mutate(review.id, { onError: (error) => toast.error(error.message) })} />

  const tallBar = outdatedWorkflow || review.github_state === 'failed' || review.github_state === 'skipped'

  return <div className="w-full">
    <PageHeading title={<>{title}{review.pr_number != null && <>{' '}<span className="ml-2 font-normal text-muted-foreground">#{review.pr_number}</span></>}</>}
      description={<span className="flex flex-wrap items-center gap-x-1.5"><span>{context.repositoryName(review)}</span>{detail.scan && <><span aria-hidden="true">·</span><span>commit <code className="font-mono text-xs text-foreground">{shortSha(detail.scan.head_sha)}</code></span>{detail.scan.scanner_version && <><span aria-hidden="true">·</span><span>{t('securityReviews.scannerVersion', { version: detail.scan.scanner_version })}</span></>}</>}
        <span aria-hidden="true">·</span><span>{review.assignee_id ? t('securityReviews.assignedTo', { name: review.assignee_id === me ? t('securityReviews.assignedYou') : nameOf(review.assignee_id) }) : t('securityReviews.unassigned')}</span></span>}
      actions={request ? <Button variant="outline" className="max-sm:size-11 max-sm:px-0" nativeButton={false} render={<Link role="link" to={withWorkspaceId(`/repositories/${review.repository_id}/${request.id}`, workspaceId)} aria-label={t('securityReviews.openPullRequest')} />}><span className="max-sm:hidden">{t('securityReviews.openPr')}</span><ArrowUpRight aria-hidden="true" className="size-4" /></Button> : undefined} />
    {superseded && <p className="mb-5 text-muted-foreground">{t('securityReviews.superseded')}</p>}
    <div className="grid gap-9 lg:grid-cols-[minmax(0,1fr)_440px] lg:items-start">
      <ReviewEvidence scan={detail.scan} findings={detail.findings} loading={detail.evidenceLoading} error={detail.evidenceError} onRetry={detail.refetch} scanLookupIncomplete={detail.scanLookupIncomplete} pullRequestUrl={request?.url ?? null} files={files} scanRunId={detail.scanRunId} />
      {!superseded && (isMobile
        ? <>
          {/* In the body: the page wrapper has a transform, which would pin this to the end of the page instead. */}
          {createPortal(<div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{delivery('mb-2')}<Button className="h-11 w-full" onClick={() => setSheetOpen(true)}>{done ? t('securityReviews.decision.edit') : t('securityReviews.decision.title')}</Button></div>, document.body)}
          {/* Room for the bar, which is taller while it explains why GitHub was not updated. */}
          <div className={tallBar ? 'h-48' : 'h-24'} aria-hidden="true" />
          {/* Closing the sheet drops the form, so there is nothing left to protect. */}
          <Sheet open={sheetOpen} onOpenChange={(next) => { setSheetOpen(next); if (!next) showSaved() }}><SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-2xl p-4" aria-label={t('securityReviews.decision.aria')}>
            <SheetHeader className="p-0"><SheetTitle>{done ? t('securityReviews.decision.edit') : t('securityReviews.decision.title')}</SheetTitle><SheetDescription className="sr-only">{t('securityReviews.decision.description')}</SheetDescription></SheetHeader>
            <div className="pt-3">{notices}{form}<History events={detail.events} nameOf={nameOf} /></div>
          </SheetContent></Sheet>
        </>
        : <aside aria-label={t('securityReviews.decision.aria')} className="rounded-[var(--radius-card)] border p-5 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
          {!review.assignee_id && !done && <div className="mb-4 flex items-center justify-between gap-3 text-[length:var(--type-sm)] text-muted-foreground"><span>{t('securityReviews.nobodyYet')}</span><Button size="sm" variant="outline" disabled={actions.take.isPending} onClick={() => actions.take.mutate(review.id, { onSuccess: () => toast.success(t('securityReviews.tookSelf')), onError: (error) => toast.error(error.message) })}>{t('securityReviews.takeIt')}</Button></div>}
          {notices}{delivery('mb-4')}{form}<History events={detail.events} nameOf={nameOf} />
        </aside>)}
      {superseded && <div><History events={detail.events} nameOf={nameOf} /></div>}
    </div>
  </div>
}

function History({ events, nameOf }: { events: ReturnType<typeof useScanReview>['events']; nameOf: (id: string | null) => string }) {
  const { t } = useTranslation('reviews')
  if (!events.length) return null
  return <section aria-label={t('securityReviews.history')} className="mt-6 border-t pt-4">
    <h2 className="mb-2 text-[length:var(--type-sm)] font-medium">{t('securityReviews.history')}</h2>
    <ol className="space-y-1 text-[length:var(--type-sm)] text-muted-foreground">
      {[...events].sort((a, b) => compareText(b.created_at, a.created_at) || b.id - a.id).map((event) => <li key={event.id}>{eventText(event, nameOf)} · {formatRelative(event.created_at)}</li>)}
    </ol>
  </section>
}
