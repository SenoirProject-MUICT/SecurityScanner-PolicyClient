import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageHeading } from '@/components/page-heading'
import { ReviewEvidence } from '@/components/scan-reviews/review-evidence'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { StateNotice } from '@/components/state-view/state-view'
import { goneBecause, onDate, ownConnection, scanTitle } from '@/libs/disconnected-history/format'
import { compareText } from '@/libs/format'
import type { DisconnectedRepository } from '@/libs/disconnected-history/types'
import { shortSha } from '@/libs/repositories/format'
import { eventText, riskTypeNames } from '@/libs/scan-reviews/format'
import { useRiskTypes, type useScanReview } from '@/libs/scan-reviews/hooks'
import type { ScanReview } from '@/libs/scan-reviews/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

type Props = {
  review: ScanReview
  detail: ReturnType<typeof useScanReview>
  repository: DisconnectedRepository | null
  /** Null when the connections couldn't be read. */
  connections: { accountLogin: string }[] | null
  nameOf: (id: string | null) => string
}

/** A review whose repository is disconnected: what was found and decided. Nothing here can change it. */
export function ReviewRecord({ review, detail, repository, connections, nameOf }: Props) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { types } = useRiskTypes()
  const since = review.repository_disconnected_at!
  const account = repository?.account_login ?? null
  const removed = repository?.disconnected_reason === 'repository_removed'
  const why = repository ? goneBecause(repository, connections) : t('repositories.disconnected.goneUnknown')
  // Only an account known to be away is what the review waits for; otherwise it is the repository.
  const awaitsAccount = !removed && repository && connections && !ownConnection(repository, connections)
  const title = scanTitle(review)
  const names = riskTypeNames(review.risk_type_keys, types)
  const events = [...detail.events].sort((a, b) => compareText(b.created_at, a.created_at) || b.id - a.id)

  return <div className="w-full">
    <PageHeading title={<span className="[overflow-wrap:anywhere]">{title}{review.pr_number != null && <>{' '}<span className="ml-2 font-normal text-muted-foreground">#{review.pr_number}</span></>}</span>}
      description={<span className="flex flex-wrap items-center gap-x-1.5">
        <Link to={withWorkspaceId(`/repositories/${review.repository_id}`, workspaceId)} className="underline underline-offset-2 [overflow-wrap:anywhere]">{repository?.name ?? t('securityReviews.repository')}</Link>
        {detail.scan && <><span aria-hidden="true">·</span><span>commit <code className="font-mono text-xs text-foreground">{shortSha(detail.scan.head_sha)}</code></span>{detail.scan.scanner_version && <><span aria-hidden="true">·</span><span>{t('securityReviews.scannerVersion', { version: detail.scan.scanner_version })}</span></>}</>}
      </span>} />
    <div className="mb-5"><StateNotice message={t('scanHistory.record.readOnly', { because: why })} /></div>
    <div className="grid gap-9 lg:grid-cols-[minmax(0,1fr)_440px] lg:items-start">
      <ReviewEvidence scan={detail.scan} findings={detail.findings} loading={detail.evidenceLoading} error={detail.evidenceError} onRetry={detail.refetch} scanLookupIncomplete={detail.scanLookupIncomplete} noPullRequest />
      <aside aria-label={t('scanHistory.record.decision')} className="rounded-[var(--radius-card)] border p-5">
        <h2 className="text-[length:var(--type-base)] font-semibold">
          {review.decision ? <><span className={review.decision === 'risky' ? 'text-[var(--danger-text)]' : 'text-[var(--success-text)]'}>{t(review.decision === 'risky' ? 'securityReviews.decision.riskyTitle' : 'securityReviews.decision.safeTitle')}</span>{review.severity && <> · <SeverityWord severity={review.severity} /></>}</>
            : review.superseded_at ? t('scanHistory.record.replaced') : t('scanHistory.record.noDecision')}
        </h2>
        <p className="mt-1 text-[length:var(--type-sm)] text-muted-foreground">
          {review.decision && review.decided_at ? t('scanHistory.record.decidedByOn', { name: nameOf(review.decided_by), date: onDate(review.decided_at) })
            : review.superseded_at ? t('scanHistory.record.supersededBody')
            : `${t('scanHistory.record.onHoldSince', { date: onDate(since) })}${review.assignee_id ? t('scanHistory.record.returnsTo', { when: awaitsAccount ? t('scanHistory.record.whenAccount', { account: account ?? t('scanHistory.disconnected.theAccount') }) : t('scanHistory.record.whenRepo'), name: nameOf(review.assignee_id) }) : ''}`}
        </p>
        {names.length > 0 && <Fact title={t('scanHistory.record.riskTypes')}>{names.join(', ')}</Fact>}
        {review.reason && <Fact title={t('scanHistory.record.reason')}>{review.reason}</Fact>}
        {!review.superseded_at && <Fact title={t('scanHistory.record.githubCheck')}>
          {!review.decision ? t('scanHistory.record.checkWaiting')
            : review.github_state === 'sent' ? t(review.decision === 'safe' ? 'scanHistory.record.checkSentPassed' : 'scanHistory.record.checkSentFailed')
            : t('scanHistory.record.checkNotSent')}
        </Fact>}
        <section aria-label={t('securityReviews.history')} className="mt-5 border-t pt-4">
          <h3 className="mb-2 text-[length:var(--type-sm)] font-medium">{t('securityReviews.history')}</h3>
          <ol className="space-y-1 text-[length:var(--type-sm)] text-muted-foreground">
            <li>{removed ? t('scanHistory.disconnected.removedFromApp') : t('scanHistory.record.githubDisconnected')} · {onDate(since)}</li>
            {events.map((event) => <li key={event.id}>{eventText(event, nameOf)} · {onDate(event.created_at)}</li>)}
          </ol>
        </section>
      </aside>
    </div>
  </div>
}

function Fact({ title, children }: { title: string; children: React.ReactNode }) {
  return <>
    <h3 className="mt-4 text-[length:var(--type-sm)] font-medium">{title}</h3>
    <p className="mt-1 text-[length:var(--type-sm)] [overflow-wrap:anywhere]">{children}</p>
  </>
}
