import type { CheckStatus, PullRequestStatus, ReviewRequest } from './types'

export type StepId = 'opened' | 'checks' | 'scan' | 'review' | 'merge'
export type Step = { id: StepId; label: string; status: CheckStatus; summary: string; /** What holds the pull request here; null when this step is fine. */ holding: string | null; /** The pull request is merged or closed; nothing is left to do. */ terminal?: boolean }

const reviewText = { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' } as const

/** Checks step: what failed or is still running, in plain words. Only required checks hold the merge; a cancelled one counts as failed, as it does for the API. */
export function describeChecks(status: PullRequestStatus) {
  const failed = status.checks.filter((check) => check.status === 'failure' || check.status === 'cancelled')
  const running = status.checks.filter((check) => check.status === 'in_progress' || check.status === 'queued')
  const label = (list: typeof failed) => {
    // Several runs or workflows can share a check name; say it once.
    const names = [...new Set(list.map((check) => check.name))]
    const shown = names.slice(0, 3).join(', ')
    return `${names.length > 3 ? `${shown} and ${names.length - 3} more` : shown} ${list.every((check) => check.status === 'cancelled') ? 'cancelled' : 'failed'}`
  }
  const requiredFailed = failed.filter((check) => check.required)
  const requiredRunning = running.filter((check) => check.required)
  const holding = requiredFailed.length ? label(requiredFailed) : requiredRunning.length ? 'required checks are still running' : null
  if (failed.length) return { status: 'failure' as const, summary: `${label(failed)}${running.length ? ` · ${running.length} running` : ''}`, holding }
  // The list is capped, so a failure beyond it shows only in GitHub's rollup, even while listed checks still run.
  if (status.checksTruncated && status.checksState === 'failure') return { status: 'failure' as const, summary: `A check that is not listed failed${running.length ? ` · ${running.length} running` : ''}`, holding }
  if (running.length) return { status: 'in_progress' as const, summary: `${running.length} ${running.length === 1 ? 'check' : 'checks'} running`, holding }
  // The list is capped, so a check beyond it shows only in GitHub's rollup.
  if (status.checksTruncated && status.checksState === 'pending') return { status: 'in_progress' as const, summary: 'Checks that are not listed are running', holding: null }
  if (!status.checks.length) return { status: 'neutral' as const, summary: 'No checks reported', holding: null }
  const { passed, skipped } = countQuiet(status.checks)
  const summary = !skipped ? `All ${passed} passed` : `${passed ? `${passed} passed, ` : ''}${skipped} skipped or neutral`
  return { status: 'success' as const, summary, holding: null }
}

/** Of checks that neither failed nor still run: skipped and neutral ones did not pass. */
function countQuiet(checks: PullRequestStatus['checks']) {
  const skipped = checks.filter((check) => check.status === 'skipped' || check.status === 'neutral').length
  return { passed: checks.length - skipped, skipped }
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

export type Verdict = { tone: CheckStatus | 'merged'; headline: string; why: string }

/**
 * The one sentence a person needs: what is true about this pull request, and why or what next.
 * It holds the merge for the same reasons as the Merge step above; only the order differs, so a failed check is named before anything else.
 */
export function verdict(status: PullRequestStatus): Verdict {
  if (status.state === 'merged') return { tone: 'merged', headline: 'Merged', why: 'This pull request has been merged.' }
  if (status.state === 'closed') return { tone: 'neutral', headline: 'Closed without merging', why: 'Reopen it to continue the work.' }

  // GitHub's own reason, known only once the viewer has authorized their account.
  const reason = status.githubLogin && !status.actions.merge.allowed ? status.actions.merge.reason : null
  const held = (tone: CheckStatus, headline: string, why: string): Verdict => ({ tone, headline, why: reason ?? why })
  const checks = describeChecks(status)
  const required = status.checks.filter((check) => check.required)
  const failed = required.filter((check) => check.status === 'failure' || check.status === 'cancelled')
  const running = required.filter((check) => check.status === 'in_progress' || check.status === 'queued')

  if (failed.length) return held('failure', checks.holding!, failed.length === 1 ? 'This required check has to pass before merging.' : 'These required checks have to pass before merging.')
  if (status.isDraft) return held('neutral', 'Still a draft', 'Mark it ready for review on GitHub to merge it.')
  if (status.mergeable === 'conflicting') return held('failure', `Conflicts with ${status.targetBranch}`, 'Resolve the conflicts on GitHub, then it can merge.')
  if (status.mergeState === 'behind') return held('neutral', `Behind ${status.targetBranch}`, 'Update the branch on GitHub, then it can merge.')
  if (running.length) return held('in_progress', `Waiting for ${running.length} ${status.checks.some((check) => !check.required && (check.status === 'in_progress' || check.status === 'queued')) ? 'required ' : ''}${running.length === 1 ? 'check' : 'checks'}`, 'Merging opens up when the required checks pass.')
  if (status.reviewDecision === 'changes_requested') return held('failure', 'Changes requested', 'A reviewer has to approve before this can merge.')
  if (status.reviewDecision === 'review_required') return held('queued', 'Waiting for a review', 'GitHub blocks the merge until a reviewer approves it.')
  if (status.mergeState === 'blocked') return held('queued', 'Blocked by branch protection', 'GitHub is not allowing this merge yet.')
  if (reason) return { tone: 'neutral', headline: 'Not ready to merge', why: reason }
  if (status.mergeable === 'unknown') return { tone: 'in_progress', headline: 'Checking whether it can merge', why: 'GitHub is still working it out.' }

  // Optional checks never hold the merge, but saying "all passed" over a failing one would be wrong.
  const { passed, skipped } = countQuiet(status.checks)
  const checksText = checks.status === 'failure' ? 'a check that is not required failed'
    : checks.status === 'in_progress' ? 'optional checks are still running'
      : checks.status === 'neutral' ? 'no checks reported'
        : !skipped || status.checksTruncated ? 'checks passed'
          : passed ? `checks passed, ${skipped} skipped or neutral` : 'checks were skipped or neutral'
  const facts = [checksText, status.reviewDecision === 'approved' ? 'review approved' : null, 'no conflicts'].filter(Boolean).join(', ')
  return { tone: 'success', headline: 'Ready to merge', why: `${facts[0].toUpperCase()}${facts.slice(1)}.` }
}
