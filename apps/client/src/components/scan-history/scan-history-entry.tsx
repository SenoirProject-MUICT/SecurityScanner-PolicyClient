import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/ui/avatar'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { onDate, scanTitle } from '@/libs/disconnected-history/format'
import type { HistoryScan } from '@/libs/disconnected-history/types'
import { isReviewSeverity, riskTypeNames, severityLabel, summariseNames } from '@/libs/scan-reviews/format'
import type { RiskType } from '@/libs/scan-reviews/types'

const SAID_KEYS = { allow: 'scanHistory.entry.allowed', review: 'scanHistory.entry.askedReview', block: 'scanHistory.entry.blocked', error: 'scanHistory.entry.couldNotFinish', nothing_to_scan: 'scanHistory.entry.nothingToScan' } as const

/** "Title #12", or "Pull request #12" when no title was kept. The number is shown once either way. */
export function ScanHeading({ scan }: { scan: Pick<HistoryScan, 'pr_title' | 'pr_number'> }) {
  return <>{scanTitle(scan)}{scan.pr_number != null && <>{' '}<span className="ml-1.5 font-normal text-muted-foreground">#{scan.pr_number}</span></>}</>
}

/** One kept scan: what it was, what came of it, and when. A review is simply its scan's outcome. */
export function ScanHistoryEntry({ scan, to, onHold, types, nameOf }: { scan: HistoryScan; to: string; onHold: boolean; types: RiskType[]; nameOf: (id: string | null) => string }) {
  const { t } = useTranslation('reviews')
  const review = scan.review
  const counts = Object.entries(scan.severity_counts).filter(([, count]) => count > 0)
  const person = review ? (review.decision ? review.decided_by : review.assignee_id) : null
  const names = review ? riskTypeNames(review.risk_type_keys, types) : []
  return <article className="border-b border-border py-3.5 last:border-b-0">
    <h2 className="text-[length:var(--type-base)] font-medium [overflow-wrap:anywhere]">
      <Link to={to} className="rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"><ScanHeading scan={scan} /></Link>
    </h2>
    <p className="mt-0.5 text-[length:var(--type-sm)] text-muted-foreground [overflow-wrap:anywhere]">
      {!review ? <><span className="text-foreground">{scan.verdict ? t(SAID_KEYS[scan.verdict]) : t('scanHistory.entry.didNotFinish')}</span>{(scan.verdict === 'block' || scan.verdict === 'review') && counts.length > 0 && <> · {counts.map(([severity, count]) => `${count} ${isReviewSeverity(severity) ? severityLabel[severity] : severity}`).join(', ')}</>}</>
        : review.decision ? <><span className={review.decision === 'risky' ? 'font-medium text-[var(--danger-text)]' : 'font-medium text-[var(--success-text)]'}>{t(review.decision === 'risky' ? 'securityReviews.decision.riskyTitle' : 'securityReviews.decision.safeTitle')}</span>{review.severity && <> · <SeverityWord severity={review.severity} /></>}{names.length > 0 && <> · {summariseNames(names)}</>}</>
        : <><span className="font-medium text-foreground">{onHold ? t('scanHistory.entry.onHold') : t('scanHistory.entry.needsReview')}</span>{review.suggested_severity && <>{t('securityReviews.entry.highestFindingPrefix')} <SeverityWord severity={review.suggested_severity} /></>}</>}
    </p>
    {scan.reasons.length > 0 && <p className="mt-1 line-clamp-2 text-[length:var(--type-sm)] [overflow-wrap:anywhere]">{scan.reasons.join(' · ')}</p>}
    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[length:var(--type-sm)] text-muted-foreground">
      {person && <><span className="inline-flex min-w-0 items-center gap-1.5"><Avatar name={nameOf(person)} size={24} className="size-4" />{nameOf(person)}</span><span aria-hidden="true">·</span></>}
      <span>{review?.decided_at ? t('scanHistory.entry.decided', { date: onDate(review.decided_at) }) : t('scanHistory.entry.scanned', { date: onDate(scan.completed_at ?? scan.created_at) })}</span>
    </p>
  </article>
}
