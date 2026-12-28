import { useState } from 'react'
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
  const title = review ? context.title(review) : 'Review'
  const outdatedWorkflow = useOutdatedWorkflow(context.repositoryList.find((repo) => repo.id === review?.repository_id) ?? null)
  // A disconnected repository's review is part of that repository's history.
  const gone = review?.repository_disconnected_at ? context.disconnected.find((repo) => repo.id === review.repository_id) ?? null : null
  usePageBreadcrumb(deleted.deletion
    ? [{ label: 'Security reviews', to: queuePath }, { label: 'Review' }]
    : review?.repository_disconnected_at
    ? [{ label: 'Repository', to: '/repositories' }, { label: gone?.name ?? 'Repository', to: `/repositories/${review.repository_id}` }, { label: review.pr_number != null ? `#${review.pr_number}` : 'Review' }]
    : [{ label: 'Security reviews', to: queuePath }, detail.isLoading ? { label: 'Review', pending: true } : { label: review ? `${title}${review.pr_number != null ? ` #${review.pr_number}` : ''}` : 'Review' }])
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
  if (detail.isLoading || deleted.isLoading || (review?.repository_disconnected_at && (context.disconnectedLoading || context.connectionsLoading))) return <div className="w-full"><PageHeading title={<Skeleton aria-hidden="true" className="h-7 w-72 max-w-full" />} description={<Skeleton aria-hidden="true" className="h-4 w-80 max-w-full" />} />
    <LoadingStatus label="Loading review"><div className="grid gap-9 lg:grid-cols-[minmax(0,1fr)_440px]"><div><Skeleton className="h-6 w-64" /><Skeleton className="mt-4 h-40 w-full" /></div><Skeleton className="h-96 w-full" /></div></LoadingStatus></div>
  if (deleted.deletion) return <DeletedHistory deletion={deleted.deletion} />
  if (!review) {
    const forbidden = detail.errorStatus === 403
    return <div className="w-full">{detail.errorStatus === 404 ? <StateView kind="not-found" title="This review isn’t available" description="It may belong to another workspace, or it was removed." action={{ label: 'Back to Security reviews', href: queueHref }} />
      : forbidden ? <StateView kind="no-access" title="Only security admins and owners can open reviews" description="Ask a workspace owner to change your role if you need to review scans." action={{ label: 'Back to Overview', href: withWorkspaceId('/', workspaceId) }} />
      : <StateView kind="error" title="Couldn’t load this review" description={detail.error || 'Something went wrong.'} action={{ label: 'Try again', onClick: detail.refetch }} secondaryAction={{ label: 'Back to Security reviews', href: queueHref }} />}</div>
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
  const saveError = actions.save.error && actions.save.variables?.input.scan_run_id === review.scan_run_id && !(conflict && othersSaved) ? { message: actions.save.error instanceof Error ? actions.save.error.message : 'Couldn’t save the review.', conflict } : null
  // What was typed gives way to the saved decision, and with it any refusal of what was typed.
  const showSaved = () => { if (actions.save.isError) actions.save.reset(); setTouched(false) }
  const safeBlocked = approval.data?.reason ? <SafeBlocked approval={approval.data} requestId={request?.id ?? null} nameOf={nameOf} /> : null
  const form = <ReviewForm safeBlocked={safeBlocked} key={`${review.id}-${filled.revision}-${review.scan_run_id}`} onTouched={() => setTouched(true)} review={review} types={types} suggestedSeverity={detail.suggestedSeverity} saving={actions.save.isPending} error={saveError}
    onReload={() => { showSaved(); detail.refetch() }}
    onSave={(input) => actions.save.mutate({ reviewId: review.id, input }, { onSuccess: () => { toast.success(done ? 'Review updated' : 'Review saved'); setSheetOpen(false) } })} />
  const notices = <>
    {movedOn && <p role="alert" className="mb-4 text-[length:var(--type-sm)] text-[var(--danger-text)]">A newer scan arrived while you were here. Check it, then decide again.</p>}
    {othersSaved && <p role="alert" className="mb-4 text-[length:var(--type-sm)] text-[var(--danger-text)]">{nameOf(review.decided_by)} saved a decision while you were here. Yours is still below, and saving replaces theirs. <button type="button" className="underline max-sm:-my-3.5 max-sm:inline-block max-sm:py-3.5" onClick={showSaved}>Show theirs</button></p>}
    {carried && done && <p className="mb-4 text-[length:var(--type-sm)] text-muted-foreground">{review.decision === 'safe' ? 'Same files as before, so the earlier decision was reused.' : 'An earlier decision was carried over to this scan. Check the findings before changing it.'}</p>}
    {done && review.decided_by && <p className="mb-4 text-[length:var(--type-sm)] text-muted-foreground">Decided by {nameOf(review.decided_by)} {review.decided_at ? formatRelative(review.decided_at) : ''}{review.revision > 1 ? ` · edited ${review.revision - 1} ${review.revision === 2 ? 'time' : 'times'}` : ''}.</p>}
  </>

  const delivery = (className: string) => <GithubDelivery review={review} stalled={detail.deliveryStalled} outdatedWorkflow={outdatedWorkflow} className={className}
    updatePath={withWorkspaceId(`/repositories/${review.repository_id}/scanner-setup`, workspaceId)}
    retrying={actions.sendToGithub.isPending} onRetry={() => actions.sendToGithub.mutate(review.id, { onError: (error) => toast.error(error.message) })} />

  const tallBar = outdatedWorkflow || review.github_state === 'failed' || review.github_state === 'skipped'

  return <div className="w-full">
    <PageHeading title={<>{title}{review.pr_number != null && <>{' '}<span className="ml-2 font-normal text-muted-foreground">#{review.pr_number}</span></>}</>}
      description={<span className="flex flex-wrap items-center gap-x-1.5"><span>{context.repositoryName(review)}</span>{detail.scan && <><span aria-hidden="true">·</span><span>commit <code className="font-mono text-xs text-foreground">{shortSha(detail.scan.head_sha)}</code></span>{detail.scan.scanner_version && <><span aria-hidden="true">·</span><span>scanner {detail.scan.scanner_version}</span></>}</>}
        <span aria-hidden="true">·</span><span>{review.assignee_id ? `Assigned to ${review.assignee_id === me ? 'you' : nameOf(review.assignee_id)}` : 'Unassigned'}</span></span>}
      actions={request ? <Button variant="outline" className="max-sm:size-11 max-sm:px-0" nativeButton={false} render={<Link role="link" to={withWorkspaceId(`/repositories/${review.repository_id}/${request.id}`, workspaceId)} aria-label="Open the pull request" />}><span className="max-sm:hidden">Open the PR</span><ArrowUpRight aria-hidden="true" className="size-4" /></Button> : undefined} />
    {superseded && <p className="mb-5 text-muted-foreground">A newer commit changed the scanned content, so a new review replaced this one. It is kept here for the record.</p>}
    <div className="grid gap-9 lg:grid-cols-[minmax(0,1fr)_440px] lg:items-start">
      <ReviewEvidence scan={detail.scan} findings={detail.findings} loading={detail.evidenceLoading} error={detail.evidenceError} onRetry={detail.refetch} scanLookupIncomplete={detail.scanLookupIncomplete} pullRequestUrl={request?.url ?? null} files={files} scanRunId={detail.scanRunId} />
      {!superseded && (isMobile
        ? <>
          {/* In the body: the page wrapper has a transform, which would pin this to the end of the page instead. */}
          {createPortal(<div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{delivery('mb-2')}<Button className="h-11 w-full" onClick={() => setSheetOpen(true)}>{done ? 'Edit your decision' : 'Your decision'}</Button></div>, document.body)}
          {/* Room for the bar, which is taller while it explains why GitHub was not updated. */}
          <div className={tallBar ? 'h-48' : 'h-24'} aria-hidden="true" />
          {/* Closing the sheet drops the form, so there is nothing left to protect. */}
          <Sheet open={sheetOpen} onOpenChange={(next) => { setSheetOpen(next); if (!next) showSaved() }}><SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-2xl p-4" aria-label="Your decision">
            <SheetHeader className="p-0"><SheetTitle>{done ? 'Edit your decision' : 'Your decision'}</SheetTitle><SheetDescription className="sr-only">Decide whether this scan result is safe or risky.</SheetDescription></SheetHeader>
            <div className="pt-3">{notices}{form}<History events={detail.events} nameOf={nameOf} /></div>
          </SheetContent></Sheet>
        </>
        : <aside aria-label="Your decision" className="rounded-[var(--radius-card)] border p-5 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
          {!review.assignee_id && !done && <div className="mb-4 flex items-center justify-between gap-3 text-[length:var(--type-sm)] text-muted-foreground"><span>Nobody has this review yet.</span><Button size="sm" variant="outline" disabled={actions.take.isPending} onClick={() => actions.take.mutate(review.id, { onSuccess: () => toast.success('You took this review'), onError: (error) => toast.error(error.message) })}>Take it</Button></div>}
          {notices}{delivery('mb-4')}{form}<History events={detail.events} nameOf={nameOf} />
        </aside>)}
      {superseded && <div><History events={detail.events} nameOf={nameOf} /></div>}
    </div>
  </div>
}

function History({ events, nameOf }: { events: ReturnType<typeof useScanReview>['events']; nameOf: (id: string | null) => string }) {
  if (!events.length) return null
  return <section aria-label="History" className="mt-6 border-t pt-4">
    <h2 className="mb-2 text-[length:var(--type-sm)] font-medium">History</h2>
    <ol className="space-y-1 text-[length:var(--type-sm)] text-muted-foreground">
      {[...events].sort((a, b) => compareText(b.created_at, a.created_at) || b.id - a.id).map((event) => <li key={event.id}>{eventText(event, nameOf)} · {formatRelative(event.created_at)}</li>)}
    </ol>
  </section>
}
