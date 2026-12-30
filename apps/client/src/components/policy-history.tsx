import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { formatDateTime } from '@/libs/policies/status-view'
import type { PolicyApprovalAction, PolicyApprovalEvent } from '@/libs/policies'

const verbs: Record<PolicyApprovalAction, (version: number) => string> = {
  submitted: (v) => i18n.t('policies:policyDetail.history.action.submitted', { version: v }),
  approved: (v) => i18n.t('policies:policyDetail.history.action.approved', { version: v }),
  rejected: (v) => i18n.t('policies:policyDetail.history.action.rejected', { version: v }),
  reopened: () => i18n.t('policies:policyDetail.history.action.reopened'),
  deactivated: () => i18n.t('policies:policyDetail.history.action.deactivated'),
  reactivated: () => i18n.t('policies:policyDetail.history.action.reactivated'),
  published: (v) => i18n.t('policies:policyDetail.history.action.published', { version: v }),
  returned_to_draft: () => i18n.t('policies:policyDetail.history.action.returnedToDraft'),
  labels_changed: () => i18n.t('policies:policyDetail.history.action.labelsChanged'),
}

const PREVIEW = 5
const PAGE = 50

/**
 * Newest first. The note of the decision that is still current is shown in the status bar, so its
 * row leaves the text out (`hiddenNoteId`) rather than printing it twice.
 */
export function PolicyHistory({ events, isLoading, error, currentUserId, hiddenNoteId, onRetry }: {
  events: PolicyApprovalEvent[]
  isLoading: boolean
  error: string
  currentUserId: string
  hiddenNoteId?: string
  onRetry: () => void
}) {
  const { t } = useTranslation('policies')
  const [expanded, setExpanded] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const visible = expanded ? events.slice(0, shown) : events.slice(0, PREVIEW)
  const showLoading = useLoadingIndicator(isLoading)
  return <section className="policy-history" aria-labelledby="policy-history-title">
    <h2 id="policy-history-title">{t('policyDetail.history.title')}{!isLoading && !error && events.length > 0 && <span className="policy-history-count">{events.length === 1 ? t('policyDetail.history.eventOne', { n: events.length }) : t('policyDetail.history.eventMany', { n: events.length })}</span>}</h2>
    {isLoading || showLoading ? <LoadingStatus visible={showLoading} className="policy-history-skeleton" label={t('policyDetail.history.loading')}>{[0, 1, 2].map((item) => <div key={item}><Skeleton className="size-6 rounded-full" /><div><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-[30%]" /></div></div>)}</LoadingStatus>
      : error ? <p className="policy-history-empty" role="alert">{t('policyDetail.common.loadHistoryFailed')} {error} <Button type="button" variant="ghost" size="sm" onClick={onRetry}>{t('policyDetail.common.tryAgain')}</Button></p>
      : events.length === 0 ? <p className="policy-history-empty">{t('policyDetail.common.noHistory')}</p>
      : <>
        <ol className="policy-history-list">{visible.map((event) => {
          const actor = event.actorId && event.actorId === currentUserId ? t('status.view.you') : event.actorName || t('policyDetail.spine.member')
          return <li key={event.id}>
            <Avatar name={event.actorName || t('policyDetail.history.member')} src={event.actorAvatarUrl} size={24} />
            <div>
              <p><strong>{actor}</strong> {verbs[event.action](event.policyVersion)}{event.selfApproved && <span className="policy-self-tag">{t('policyDetail.history.selfApproved')}</span>}</p>
              <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
              {event.note && event.id !== hiddenNoteId && <p className="policy-history-note">{event.note}</p>}
            </div>
          </li>
        })}</ol>
        {events.length > PREVIEW && <div className="policy-history-more">
          {!expanded ? <Button type="button" variant="ghost" onClick={() => setExpanded(true)}>{t('policyDetail.history.showAll', { n: events.length })}</Button>
            : <>
              {shown < events.length && <Button type="button" variant="ghost" onClick={() => setShown(shown + PAGE)}>{t('policyDetail.history.showMore', { n: Math.min(PAGE, events.length - shown) })}</Button>}
              <Button type="button" variant="ghost" onClick={() => { setExpanded(false); setShown(PAGE) }}>{t('policyDetail.history.showFewer')}</Button>
            </>}
        </div>}
      </>}
  </section>
}
