import i18n from '../i18n/index.ts'
import type { CheckStatus, PullRequestStatus, ReviewRequest } from './types'

export type StepId = 'opened' | 'checks' | 'scan' | 'review' | 'merge'
export type Step = { id: StepId; label: string; status: CheckStatus; summary: string; /** What holds the pull request here; null when this step is fine. */ holding: string | null; /** The pull request is merged or closed; nothing is left to do. */ terminal?: boolean }

const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:pullRequests.lifecycle.${key}`, { ...(opts ?? {}), lng: i18n.language })

const reviewText = () => ({
  approved: tr('review.approved'),
  changes_requested: tr('review.changesRequested'),
  review_required: tr('review.reviewRequired'),
})

const stepLabel = (id: StepId) => tr(`steps.${id}`)

/** Checks step: what failed or is still running, in plain words. Only required checks hold the merge; a cancelled one counts as failed, as it does for the API. */
export function describeChecks(status: PullRequestStatus) {
  const failed = status.checks.filter((check) => check.status === 'failure' || check.status === 'cancelled')
  const running = status.checks.filter((check) => check.status === 'in_progress' || check.status === 'queued')
  const label = (list: typeof failed) => {
    // Several runs or workflows can share a check name; say it once.
    const names = [...new Set(list.map((check) => check.name))]
    const shown = names.slice(0, 3).join(', ')
    const listed = names.length > 3 ? tr('checks.andMore', { shown, count: names.length - 3 }) : shown
    return tr(list.every((check) => check.status === 'cancelled') ? 'checks.cancelled' : 'checks.failed', { names: listed })
  }
  const requiredFailed = failed.filter((check) => check.required)
  const requiredRunning = running.filter((check) => check.required)
  const holding = requiredFailed.length ? label(requiredFailed) : requiredRunning.length ? tr('checks.requiredRunning') : null
  if (failed.length) return { status: 'failure' as const, summary: `${label(failed)}${running.length ? tr('checks.runningSuffix', { count: running.length }) : ''}`, holding }
  // The list is capped, so a failure beyond it shows only in GitHub's rollup, even while listed checks still run.
  if (status.checksTruncated && status.checksState === 'failure') return { status: 'failure' as const, summary: `${tr('checks.unlistedFailed')}${running.length ? tr('checks.runningSuffix', { count: running.length }) : ''}`, holding }
  if (running.length) return { status: 'in_progress' as const, summary: tr(running.length === 1 ? 'checks.runningOne' : 'checks.runningOther', { count: running.length }), holding }
  // The list is capped, so a check beyond it shows only in GitHub's rollup.
  if (status.checksTruncated && status.checksState === 'pending') return { status: 'in_progress' as const, summary: tr('checks.unlistedRunning'), holding: null }
  if (!status.checks.length) return { status: 'neutral' as const, summary: tr('checks.none'), holding: null }
  const { passed, skipped } = countQuiet(status.checks)
  const summary = !skipped ? tr('checks.allPassed', { count: passed })
    : passed ? tr('checks.passedThenSkipped', { passed, skipped })
      : tr('checks.skippedOnly', { skipped })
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
  const opened: Step = { id: 'opened', label: stepLabel('opened'), status: 'success', summary: request.author.login, holding: null }
  if (!status) return [opened, ...(['checks', 'review', 'merge'] as const).map((id): Step => ({ id, label: stepLabel(id), status: 'neutral', summary: tr('steps.loading'), holding: null }))]
  const checks = describeChecks(status)
  const reviewLabels = reviewText()
  const review: Step = status.reviewDecision === 'approved' ? { id: 'review', label: stepLabel('review'), status: 'success', summary: reviewLabels.approved, holding: null }
    : status.reviewDecision === 'changes_requested' ? { id: 'review', label: stepLabel('review'), status: 'failure', summary: reviewLabels.changes_requested, holding: tr('holding.changesRequested') }
      : status.reviewDecision === 'review_required' ? { id: 'review', label: stepLabel('review'), status: 'queued', summary: reviewLabels.review_required, holding: tr('holding.reviewRequired') }
        : { id: 'review', label: stepLabel('review'), status: 'neutral', summary: tr('review.none'), holding: null }
  // The merge decision comes from GitHub's live state. When the signed-in account may act and GitHub blocks the merge, the step says so; the actions under it print the API's own reason once.
  const apiReason = status.githubLogin && !status.actions.merge.allowed ? status.actions.merge.reason : null
  // Draft and mergeability come from the live status; the imported request can lag behind a poll.
  const hold = status.isDraft ? tr('holding.draft')
    : status.mergeable === 'conflicting' ? tr('holding.conflicts')
      : status.mergeState === 'behind' ? tr('holding.behind', { branch: status.targetBranch })
        : checks.holding ?? review.holding
          // GitHub's own verdict, whether or not the viewer has linked an account: branch protection can block with every visible check green.
          ?? (status.mergeState === 'blocked' ? tr('holding.branchProtection') : null)
  const merge: Step = status.state === 'merged' ? { id: 'merge', label: stepLabel('merge'), status: 'success', summary: tr('merge.merged'), holding: null, terminal: true }
    : status.state === 'closed' ? { id: 'merge', label: stepLabel('merge'), status: 'neutral', summary: tr('merge.closed'), holding: null, terminal: true }
      : apiReason ? { id: 'merge', label: stepLabel('merge'), status: 'neutral', summary: tr('merge.notReady'), holding: tr('holding.githubBlocking') }
        : hold ? { id: 'merge', label: stepLabel('merge'), status: 'neutral', summary: tr('holding.notReady', { hold }), holding: hold }
          : status.mergeable === 'unknown' ? { id: 'merge', label: stepLabel('merge'), status: 'in_progress', summary: tr('merge.checking'), holding: null }
            : { id: 'merge', label: stepLabel('merge'), status: 'success', summary: tr('merge.ready'), holding: null }
  return [opened, { id: 'checks', label: stepLabel('checks'), status: checks.status, summary: checks.summary, holding: checks.holding }, review, merge]
}

export type Verdict = { tone: CheckStatus | 'merged'; headline: string; why: string }

/**
 * The one sentence a person needs: what is true about this pull request, and why or what next.
 * It holds the merge for the same reasons as the Merge step above; only the order differs, so a failed check is named before anything else.
 */
export function verdict(status: PullRequestStatus): Verdict {
  if (status.state === 'merged') return { tone: 'merged', headline: tr('verdict.merged'), why: tr('verdict.mergedWhy') }
  if (status.state === 'closed') return { tone: 'neutral', headline: tr('merge.closed'), why: tr('verdict.closedWhy') }

  // GitHub's own reason, known only once the viewer has authorized their account.
  const reason = status.githubLogin && !status.actions.merge.allowed ? status.actions.merge.reason : null
  const held = (tone: CheckStatus, headline: string, why: string): Verdict => ({ tone, headline, why: reason ?? why })
  const checks = describeChecks(status)
  const required = status.checks.filter((check) => check.required)
  const failed = required.filter((check) => check.status === 'failure' || check.status === 'cancelled')
  const running = required.filter((check) => check.status === 'in_progress' || check.status === 'queued')

  if (failed.length) return held('failure', checks.holding!, failed.length === 1 ? tr('verdict.requiredOne') : tr('verdict.requiredMany'))
  if (status.isDraft) return held('neutral', tr('verdict.draft'), tr('verdict.draftWhy'))
  if (status.mergeable === 'conflicting') return held('failure', tr('verdict.conflictsWith', { branch: status.targetBranch }), tr('verdict.conflictsWhy'))
  if (status.mergeState === 'behind') return held('neutral', tr('verdict.behind', { branch: status.targetBranch }), tr('verdict.behindWhy'))
  if (running.length) {
    const someOptionalRunning = status.checks.some((check) => !check.required && (check.status === 'in_progress' || check.status === 'queued'))
    const headline = someOptionalRunning
      ? tr(running.length === 1 ? 'verdict.waitingRequiredOne' : 'verdict.waitingRequiredOther', { count: running.length })
      : tr(running.length === 1 ? 'verdict.waitingOne' : 'verdict.waitingOther', { count: running.length })
    return held('in_progress', headline, tr('verdict.waitingWhy'))
  }
  if (status.reviewDecision === 'changes_requested') return held('failure', tr('verdict.changesRequested'), tr('verdict.changesWhy'))
  if (status.reviewDecision === 'review_required') return held('queued', tr('verdict.waitingReview'), tr('verdict.waitingReviewWhy'))
  if (status.mergeState === 'blocked') return held('queued', tr('verdict.blockedProtection'), tr('verdict.blockedProtectionWhy'))
  if (reason) return { tone: 'neutral', headline: tr('verdict.notReady'), why: reason }
  if (status.mergeable === 'unknown') return { tone: 'in_progress', headline: tr('verdict.checking'), why: tr('verdict.checkingWhy') }

  // Optional checks never hold the merge, but saying "all passed" over a failing one would be wrong.
  const { passed, skipped } = countQuiet(status.checks)
  const checksText = checks.status === 'failure' ? tr('facts.notRequiredFailed')
    : checks.status === 'in_progress' ? tr('facts.optionalRunning')
      : checks.status === 'neutral' ? tr('facts.noChecks')
        : !skipped || status.checksTruncated ? tr('facts.checksPassed')
          : passed ? tr('facts.passedSkipped', { skipped }) : tr('facts.skipped')
  const facts = [checksText, status.reviewDecision === 'approved' ? tr('facts.reviewApproved') : null, tr('facts.noConflicts')].filter(Boolean).join(', ')
  const capitalised = `${facts.charAt(0).toUpperCase()}${facts.slice(1)}`
  return { tone: 'success', headline: tr('merge.ready'), why: tr('facts.readyWhy', { facts: capitalised }) }
}
