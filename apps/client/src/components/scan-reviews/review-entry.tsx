import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { formatRelative } from '@/libs/repositories/format'
import { riskTypeNames, summariseNames, isEdited } from '@/libs/scan-reviews/format'
import type { RiskType, ScanReview } from '@/libs/scan-reviews/types'
import { SeverityWord } from './severity'

type Props = {
  review: ScanReview
  to: string
  title: string
  repository: string
  assigneeName: string | null
  currentUserId: string | null
  types: RiskType[]
  actions?: React.ReactNode
  onTake?: () => void
  taking?: boolean
}

/** One review as a readable entry: what it is, what the scanner or the reviewer said, and who has it. */
export function ReviewEntry({ review, to, title, repository, assigneeName, currentUserId, types, actions, onTake, taking }: Props) {
  const { t } = useTranslation('reviews')
  const done = Boolean(review.decided_at)
  const mine = Boolean(currentUserId) && review.assignee_id === currentUserId
  const names = riskTypeNames(review.risk_type_keys, types)
  const who = assigneeName ?? t('securityReviews.entry.unassigned')
  return <article className="grid grid-cols-[minmax(0,1fr)] gap-2 border-b border-border py-3.5 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
    <div className="min-w-0">
      <h3 className="text-[length:var(--type-base)] font-medium [overflow-wrap:anywhere]">
        <Link to={to} className="rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{title}{review.pr_number != null && <>{' '}<span className="ml-1.5 font-normal text-muted-foreground">#{review.pr_number}</span></>}</Link>
      </h3>
      <p className="mt-0.5 text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">
        {done
          ? <><span className={review.decision === 'risky' ? 'font-medium text-[var(--danger-text)]' : 'font-medium text-[var(--success-text)]'}>{t(review.decision === 'risky' ? 'securityReviews.decision.riskyTitle' : 'securityReviews.decision.safeTitle')}</span>{review.severity && <> · <SeverityWord severity={review.severity} /></>}{names.length > 0 && <> · {summariseNames(names)}</>}{isEdited(review) && <> · {t('securityReviews.entry.edited')}</>}</>
          : <>{t('securityReviews.entry.needsReview')}{review.suggested_severity && <>{t('securityReviews.entry.highestFindingPrefix')} <SeverityWord severity={review.suggested_severity} /></>}</>}
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[length:var(--type-sm)] text-muted-foreground">
        <span>{repository}</span><span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1.5">{assigneeName && <Avatar name={assigneeName} size={24} className="size-4" />}<span className={mine ? 'font-medium text-foreground' : undefined}>{mine ? t('securityReviews.entry.you') : who}</span></span><span aria-hidden="true">·</span>
        <span>{done && review.decided_at ? t('securityReviews.entry.decided', { when: formatRelative(review.decided_at) }) : t('securityReviews.entry.opened', { when: formatRelative(review.created_at) })}</span>
      </p>
    </div>
    {!done && <div className="flex flex-wrap items-center gap-2 sm:justify-end">
      {!mine && onTake && <Button variant="outline" size="sm" className="max-sm:h-11" disabled={taking} onClick={onTake} aria-label={t('securityReviews.entry.takeAria', { name: review.pr_number != null ? `${title} #${review.pr_number}` : title })}><Check aria-hidden="true" className="size-4" />{t('securityReviews.entry.take')}</Button>}
      {actions}
    </div>}
  </article>
}
