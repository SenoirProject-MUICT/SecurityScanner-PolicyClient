import type { CheckStatus, PullRequestStatus, ReviewRequest } from './types'

export type StepId = 'opened' | 'checks' | 'scan' | 'review' | 'merge'
export type Step = { id: StepId; label: string; status: CheckStatus; summary: string; /** What holds the pull request here; null when this step is fine. */ holding: string | null }

const reviewText = { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' } as const
const names = (list: string[]) => list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', ')

/** Checks step: what failed or is still running, in plain words. */
export function describeChecks(status: PullRequestStatus) {
  const failed = status.checks.filter((check) => check.status === 'failure').map((check) => check.name)
  const running = status.checks.filter((check) => check.status === 'in_progress' || check.status === 'queued').length
  if (failed.length) return { status: 'failure' as const, summary: `${names(failed)} failed${running ? ` · ${running} running` : ''}`, holding: `${names(failed)} failed` }
  if (running) return { status: 'in_progress' as const, summary: `${running} ${running === 1 ? 'check' : 'checks'} running`, holding: 'checks are still running' }
  if (!status.checks.length) return { status: 'neutral' as const, summary: 'No checks reported', holding: null }
  return { status: 'success' as const, summary: `All ${status.checks.length} passed`, holding: null }
}

/**
 * The steps of a pull request's life and what holds it. A "Security scan" step joins between Checks and Review
 * once scanner results exist; this list is the one place to add it.
 */
export function buildLifecycle(request: ReviewRequest, status: PullRequestStatus | null): Step[] {
  const opened: Step = { id: 'opened', label: 'Opened', status: 'success', summary: request.author.login, holding: null }
  if (!status) return [opened, ...(['checks', 'review', 'merge'] as const).map((id): Step => ({ id, label: id[0].toUpperCase() + id.slice(1), status: 'neutral', summary: 'Loading…', holding: null }))]
  const checks = describeChecks(status)
  const review: Step = status.reviewDecision === 'approved' ? { id: 'review', label: 'Review', status: 'success', summary: reviewText.approved, holding: null }
    : status.reviewDecision === 'changes_requested' ? { id: 'review', label: 'Review', status: 'failure', summary: reviewText.changes_requested, holding: 'changes were requested' }
      : status.reviewDecision === 'review_required' ? { id: 'review', label: 'Review', status: 'queued', summary: reviewText.review_required, holding: 'a review is required' }
        : { id: 'review', label: 'Review', status: 'neutral', summary: 'No review required', holding: null }
  const hold = request.isDraft ? 'it is a draft'
    : status.mergeable === 'conflicting' ? 'it has merge conflicts'
      : checks.holding ?? review.holding
  const merge: Step = status.state === 'merged' ? { id: 'merge', label: 'Merge', status: 'success', summary: 'Merged', holding: null }
    : status.state === 'closed' ? { id: 'merge', label: 'Merge', status: 'neutral', summary: 'Closed without merging', holding: null }
      : hold ? { id: 'merge', label: 'Merge', status: 'neutral', summary: `Not ready: ${hold}.`, holding: hold }
        : { id: 'merge', label: 'Merge', status: 'success', summary: 'Ready to merge', holding: null }
  return [opened, { id: 'checks', label: 'Checks', status: checks.status, summary: checks.summary, holding: checks.holding }, review, merge]
}

/** The one line a phone shows: the first thing that is holding the pull request. */
export function nextStep(steps: Step[]) {
  const held = steps.find((step) => step.holding && step.id !== 'merge')
  const done = steps.filter((step) => step.status === 'success').length
  const line = held ? `${held.label.toLowerCase()} — ${held.holding}` : steps.find((step) => step.id === 'merge')?.summary ?? ''
  return { line, done, total: steps.length }
}
