import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { cn } from '@/libs/utils'
import type { ScanReview } from '@/libs/scan-reviews/types'

const inline = 'h-auto px-0 text-[length:var(--type-sm)] max-md:min-h-11'

/** One quiet line saying whether the pull request's check knows about the decision. */
export function GithubDelivery({ review, stalled, outdatedWorkflow, updatePath, onRetry, retrying, className }: {
  review: ScanReview
  stalled: boolean
  /** The repository's workflow cannot read a decision at all, decided or not. */
  outdatedWorkflow: boolean
  updatePath: string
  onRetry: () => void
  retrying: boolean
  className?: string
}) {
  if (review.superseded_at) return null
  const state = review.decided_at ? review.github_state : null
  const outdated = state === 'skipped' ? review.github_code === 'workflow_outdated' : !state && outdatedWorkflow && review.pr_number != null
  if (!state && !outdated) return null

  const text = state === 'pending' ? 'Sending to GitHub…'
    : state === 'sent' ? (review.decision === 'safe' ? 'Check passed on GitHub' : 'Check failed on GitHub')
    : state === 'failed' ? <><span className="text-[var(--danger-text)]">Couldn’t update GitHub.</span> {review.github_reason}</>
    : state === 'skipped' ? review.github_reason
    : 'This repository’s scanner workflow does not read Zentra’s decision, so its check stays red.'

  return <p role="status" aria-label="GitHub check" className={cn('flex flex-wrap items-center gap-x-3 text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]', className)}>
    <span>{text}</span>
    {(state === 'failed' || stalled) && <Button variant="link" className={inline} disabled={retrying} onClick={onRetry}>Try again</Button>}
    {state === 'failed' && review.github_url && <Button variant="link" className={inline} nativeButton={false} render={<a role="link" href={review.github_url} target="_blank" rel="noreferrer" />}>Open GitHub settings</Button>}
    {outdated && <Button variant="link" className={inline} nativeButton={false} render={<Link role="link" to={updatePath} />}>Update the scanner workflow</Button>}
  </p>
}
