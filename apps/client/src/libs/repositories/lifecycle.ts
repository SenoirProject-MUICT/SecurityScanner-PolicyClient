import type { CheckStatus, PullRequestStatus, ReviewRequest } from './types'

export type StepId = 'opened' | 'checks' | 'scan' | 'review' | 'merge'
export type Step = { id: StepId; label: string; status: CheckStatus; summary: string; /** What holds the pull request here; null when this step is fine. */ holding: string | null; /** The pull request is merged or closed; nothing is left to do. */ terminal?: boolean }

const reviewText = { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' } as const

/** Checks step: what failed or is still running, in plain words. Only required checks hold the merge; a cancelled one counts as failed, as it does for the API. */
export function describeChecks(status: PullRequestStatus) {
  const failed = status.checks.filter((check) => check.status === 'failure' || check.status === 'cancelled')
  const running = status.checks.filter((check) => check.status === 'in_progress' || check.status === 'queued')
  const label = (list: typeof failed) => {
    const shown = list.slice(0, 3).map((check) => check.name).join(', ')
    return `${list.length > 3 ? `${shown} and ${list.length - 3} more` : shown} ${list.every((check) => check.status === 'cancelled') ? 'cancelled' : 'failed'}`
  }
  const requiredFailed = failed.filter((check) => check.required)
  const requiredRunning = running.filter((check) => check.required)
  const holding = requiredFailed.length ? label(requiredFailed) : requiredRunning.length ? 'required checks are still running' : null
  if (failed.length) return { status: 'failure' as const, summary: `${label(failed)}${running.length ? ` · ${running.length} running` : ''}`, holding }
  if (running.length) return { status: 'in_progress' as const, summary: `${running.length} ${running.length === 1 ? 'check' : 'checks'} running`, holding }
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
  // The merge decision comes from GitHub's live state. When the signed-in account may act and GitHub blocks the merge, the step says so; the actions under it print the API's own reason once.
  const apiReason = status.githubLogin && !status.actions.merge.allowed ? status.actions.merge.reason : null
  // Draft and mergeability come from the live status; the imported request can lag behind a poll.
  const hold = status.isDraft ? 'it is a draft'
    : status.mergeable === 'conflicting' ? 'it has merge conflicts'
      : status.mergeState === 'behind' ? `the branch is behind ${status.targetBranch}`
        : checks.holding ?? review.holding
          // GitHub's own verdict, whether or not the viewer has linked an account: branch protection can block with every visible check green.
          ?? (status.mergeState === 'blocked' ? 'branch protection is blocking the merge' : null)
  const merge: Step = status.state === 'merged' ? { id: 'merge', label: 'Merge', status: 'success', summary: 'Merged', holding: null, terminal: true }
    : status.state === 'closed' ? { id: 'merge', label: 'Merge', status: 'neutral', summary: 'Closed without merging', holding: null, terminal: true }
      : apiReason ? { id: 'merge', label: 'Merge', status: 'neutral', summary: 'Not ready to merge.', holding: 'GitHub is blocking the merge' }
        : hold ? { id: 'merge', label: 'Merge', status: 'neutral', summary: `Not ready: ${hold}.`, holding: hold }
          : status.mergeable === 'unknown' ? { id: 'merge', label: 'Merge', status: 'in_progress', summary: 'Checking whether it can merge…', holding: null }
            : { id: 'merge', label: 'Merge', status: 'success', summary: 'Ready to merge', holding: null }
  return [opened, { id: 'checks', label: 'Checks', status: checks.status, summary: checks.summary, holding: checks.holding }, review, merge]
}

/** The one line a phone shows: the final outcome if there is one, else the first thing holding the pull request. */
export function nextStep(steps: Step[]) {
  const merge = steps.find((step) => step.id === 'merge')
  const done = steps.filter((step) => step.status === 'success').length
  if (merge?.terminal) return { line: merge.summary, terminal: true, done, total: steps.length }
  const held = steps.find((step) => step.holding && step.id !== 'merge')
  return { line: held ? `${held.label.toLowerCase()} — ${held.holding}` : merge?.summary ?? '', terminal: false, done, total: steps.length }
}
