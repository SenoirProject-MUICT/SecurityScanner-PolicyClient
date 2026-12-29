import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('reviews')
  if (review.superseded_at) return null
  const state = review.decided_at ? review.github_state : null
  const outdated = state === 'skipped' ? review.github_code === 'workflow_outdated' : !state && outdatedWorkflow && review.pr_number != null
  if (!state && !outdated) return null

  const text = state === 'pending' ? t('securityReviews.delivery.sending')
    : state === 'sent' ? (review.decision === 'safe' ? t('securityReviews.delivery.passed') : t('securityReviews.delivery.failed'))
    : state === 'failed' ? <><span className="text-[var(--danger-text)]">{t('securityReviews.delivery.updateFailed')}</span> {review.github_reason}</>
    : state === 'skipped' ? review.github_reason
    : t('securityReviews.delivery.outdatedWorkflow')

  return <p role="status" aria-label={t('securityReviews.delivery.aria')} className={cn('flex flex-wrap items-center gap-x-3 text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]', className)}>
    <span>{text}</span>
    {(state === 'failed' || stalled) && <Button variant="link" className={inline} disabled={retrying} onClick={onRetry}>{t('securityReviews.tryAgain')}</Button>}
    {state === 'failed' && review.github_url && <Button variant="link" className={inline} nativeButton={false} render={<a role="link" href={review.github_url} target="_blank" rel="noreferrer" />}>{t('securityReviews.delivery.openGithubSettings')}</Button>}
    {outdated && <Button variant="link" className={inline} nativeButton={false} render={<Link role="link" to={updatePath} />}>{t('securityReviews.delivery.updateWorkflow')}</Button>}
  </p>
}
