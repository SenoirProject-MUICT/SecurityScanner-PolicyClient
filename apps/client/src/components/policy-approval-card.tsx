import { CircleCheck, CircleX, Clock, History, Pencil, Power, PowerOff, RotateCcw, Send, Undo2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'
import type { ReviewStatus } from '@/libs/workspace-settings/hooks'
import type { Policy, PolicyApprovalAction, PolicyApprovalEvent } from '@/libs/policies'

const actionCopy: Record<PolicyApprovalAction, { verb: string; icon: typeof Send }> = {
  submitted: { verb: 'submitted for approval', icon: Send },
  approved: { verb: 'approved', icon: CircleCheck },
  rejected: { verb: 'rejected', icon: CircleX },
  reopened: { verb: 'edited the approved policy', icon: RotateCcw },
  deactivated: { verb: 'turned the policy off', icon: PowerOff },
  reactivated: { verb: 'turned the policy on', icon: Power },
  published: { verb: 'saved the policy without review', icon: Upload },
  returned_to_draft: { verb: 'returned the policy to draft', icon: Undo2 },
}

type PolicyReviewAccess = { canReview: boolean; currentUserId: string; activeWriterCount: number }

export function PolicyApprovalCard({ policy, reviewStatus, reviewEnabled, onRetrySettings, events, isLoading, error, access, isBusy, onPublish, onSubmit, onApprove, onReject, onEdit }: {
  policy: Policy
  /** Until this is "ready", the card names no workflow and offers no actions. */
  reviewStatus: ReviewStatus
  reviewEnabled: boolean | undefined
  onRetrySettings: () => void
  events: PolicyApprovalEvent[]
  isLoading: boolean
  error: string
  access: PolicyReviewAccess
  isBusy: boolean
  onPublish: () => void
  onSubmit: () => void
  onApprove: () => void
  onReject: () => void
  onEdit: () => void
}) {
  const submitted = events.find((event) => event.action === 'submitted' && event.policyVersion === policy.version)
  // History is newest first, so this is the latest thing that settled the current version.
  const decisionAction = policy.status === 'rejected' ? ['rejected'] : ['approved', 'published']
  const decision = events.find((event) => decisionAction.includes(event.action) && event.policyVersion === policy.version)
  const isOwnSubmission = Boolean(policy.submittedBy && policy.submittedBy === access.currentUserId)
  const needsAnotherWriter = isOwnSubmission && access.activeWriterCount > 1
  const summary = reviewEnabled === false ? getPublishingSummary(policy, access.canReview) : getSummary(policy, submitted, decision, access.canReview)
  const inReview = reviewEnabled === true && policy.status === 'pending'

  return <Card className="detail-card policy-approval-card"><CardContent>
    <div className="approval-state">
      {reviewStatus !== 'ready' ? <div className="approval-state-copy flex-1" id="approval-summary" tabIndex={-1}>
        {reviewStatus === 'loading'
          ? <LoadingStatus className="grid gap-2" label="Loading policy review setting"><Skeleton className="h-3 w-20" /><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-full max-w-sm" /></LoadingStatus>
          : <SettingsUnavailableNotice message="Policy review settings couldn’t be loaded right now, so this policy’s workflow actions are unavailable." onRetry={onRetrySettings} />}
      </div> : <><div className="approval-state-copy" id="approval-summary" tabIndex={-1}><p className="section-eyebrow">{reviewEnabled === false ? 'PUBLISHING' : 'APPROVAL'}</p><h2>{summary.title}</h2><p>{summary.description}</p>
        {reviewEnabled && policy.status === 'rejected' && decision?.note && <blockquote className="approval-reason"><strong>{decision.actorName} wrote</strong>{decision.note}</blockquote>}
        {inReview && access.canReview && needsAnotherWriter && <p className="approval-hint">You submitted this policy, so another security admin or the owner needs to approve it.</p>}
        {inReview && access.canReview && isOwnSubmission && !needsAnotherWriter && <p className="approval-hint">You’re the only one who manages policies here, so you can approve your own submission. The history will record it as self-approved.</p>}
        {inReview && !access.canReview && <p className="approval-hint">A security admin or the workspace owner will review it.</p>}
      </div>
      <div className="approval-actions">
        {access.canReview && <>
          {reviewEnabled === false && policy.status === 'draft' && <Button className="primary-action" disabled={isBusy} onClick={onPublish}><Upload data-icon="inline-start" /> Publish</Button>}
          {reviewEnabled && (policy.status === 'draft' || policy.status === 'rejected') && <>{policy.status === 'rejected' && <Button variant="outline" onClick={onEdit}><Pencil data-icon="inline-start" /> Edit</Button>}<Button className="primary-action" disabled={isBusy} onClick={onSubmit}><Send data-icon="inline-start" /> {policy.status === 'rejected' ? 'Resubmit' : 'Submit for approval'}</Button></>}
          {inReview && <><Button variant="outline" className="approval-reject" disabled={isBusy} onClick={onReject}><CircleX data-icon="inline-start" /> Reject</Button><Button className="primary-action" disabled={isBusy || needsAnotherWriter} onClick={onApprove}><CircleCheck data-icon="inline-start" /> Approve</Button></>}
        </>}
      </div></>}
    </div>
    <section className="approval-history" aria-labelledby="approval-history-heading">
      <p className="section-eyebrow" id="approval-history-heading"><History aria-hidden="true" /> ACTIVITY HISTORY</p>
      {isLoading ? <LoadingStatus className="approval-history-loading" label="Loading approval history">{[0, 1].map((item) => <Skeleton key={item} />)}</LoadingStatus>
        : error ? <p className="muted-copy" role="alert">Could not load the approval history: {error}</p>
        : events.length ? <ol className="approval-timeline">{events.map((event) => { const { verb, icon: Icon } = actionCopy[event.action]; return <li key={event.id} className={`approval-event is-${event.action}`}>
          <span className="approval-event-icon"><Icon aria-hidden="true" /></span>
          <div className="approval-event-body"><p><strong>{event.actorName || 'A workspace member'}</strong> {verb}{event.selfApproved && <span className="approval-self-tag">Self-approved · only admin</span>}</p><small><time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time> · Version {event.policyVersion}</small>{event.note && <p className="approval-event-note">{event.note}</p>}</div>
        </li> })}</ol>
        : <p className="muted-copy"><Clock aria-hidden="true" className="approval-empty-icon" /> {reviewEnabled ? 'No approval activity yet. Policies created before approvals were introduced count as approved.' : 'No activity yet.'}</p>}
    </section>
  </CardContent></Card>
}

function getPublishingSummary(policy: Policy, canReview: boolean) {
  if (policy.status === 'draft') return canReview
    ? { title: 'Not published', description: 'Publish this policy when it’s ready. It applies to AI checks only once it’s published.' }
    : { title: 'Not published', description: 'A security admin or the workspace owner publishes it when it’s ready.' }
  return { title: 'Published', description: 'Policy review is off in this workspace, so saved changes apply without approval.' }
}

function getSummary(policy: Policy, submitted: PolicyApprovalEvent | undefined, decision: PolicyApprovalEvent | undefined, canReview: boolean) {
  const submittedBy = submitted ? ` by ${submitted.actorName}` : ''
  const submittedAt = policy.submittedAt ? ` on ${formatDate(policy.submittedAt)}` : ''
  switch (policy.status) {
    case 'draft': return canReview
      ? { title: 'Not submitted', description: 'Submit this policy when it’s ready. It applies to AI checks only after a security admin or the owner approves it.' }
      : { title: 'Not submitted', description: 'A security admin or the workspace owner submits it when it’s ready.' }
    case 'pending': return { title: 'Waiting for approval', description: `Submitted${submittedBy}${submittedAt}. It doesn’t apply to AI checks until a security admin or the owner approves it.` }
    case 'rejected': return { title: 'Changes requested', description: `${decision ? `${decision.actorName} rejected this policy on ${formatDate(decision.occurredAt)}.` : 'A security admin or the workspace owner rejected this policy.'}${canReview ? ' Update it and resubmit for approval.' : ''}` }
    default: return decision?.action === 'published'
      ? { title: 'Saved without review', description: `${decision.actorName} saved version ${policy.version} on ${formatDate(decision.occurredAt)}, while policy review was off.` }
      : { title: 'Approved', description: decision ? `${decision.actorName} approved version ${policy.version} on ${formatDate(decision.occurredAt)}.` : 'This policy is approved.' }
  }
}

function formatDate(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'recently' : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date) }
function formatDateTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Recently' : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date) }
