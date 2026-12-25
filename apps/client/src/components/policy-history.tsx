import { useState } from 'react'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { formatDateTime } from '@/libs/policies/status-view'
import type { PolicyApprovalAction, PolicyApprovalEvent } from '@/libs/policies'

const verbs: Record<PolicyApprovalAction, (version: number) => string> = {
  submitted: (v) => `submitted version ${v} for approval`,
  approved: (v) => `approved version ${v}`,
  rejected: (v) => `rejected version ${v}`,
  reopened: () => 'edited the approved policy. It stopped applying until approved again.',
  deactivated: () => 'turned the policy off',
  reactivated: () => 'turned the policy on',
  published: (v) => `published version ${v} without review`,
  returned_to_draft: () => 'moved the policy back to draft',
  labels_changed: () => 'changed the labels',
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
  const [expanded, setExpanded] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const visible = expanded ? events.slice(0, shown) : events.slice(0, PREVIEW)
  return <section className="policy-history" aria-labelledby="policy-history-title">
    <h2 id="policy-history-title">History{!isLoading && !error && events.length > 0 && <span className="policy-history-count">{events.length} {events.length === 1 ? 'event' : 'events'}</span>}</h2>
    {isLoading ? <LoadingStatus className="policy-history-skeleton" label="Loading history">{[0, 1, 2].map((item) => <div key={item}><Skeleton className="size-6 rounded-full" /><div><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-[30%]" /></div></div>)}</LoadingStatus>
      : error ? <p className="policy-history-empty" role="alert">Couldn’t load the history. {error} <Button type="button" variant="ghost" size="sm" onClick={onRetry}>Try again</Button></p>
      : events.length === 0 ? <p className="policy-history-empty">No history yet. Changes from now on appear here.</p>
      : <>
        <ol className="policy-history-list">{visible.map((event) => {
          const actor = event.actorId && event.actorId === currentUserId ? 'You' : event.actorName || 'A workspace member'
          return <li key={event.id}>
            <Avatar name={event.actorName || 'Member'} src={event.actorAvatarUrl} size={24} />
            <div>
              <p><strong>{actor}</strong> {verbs[event.action](event.policyVersion)}{event.selfApproved && <span className="policy-self-tag">Self-approved, only admin</span>}</p>
              <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
              {event.note && event.id !== hiddenNoteId && <p className="policy-history-note">{event.note}</p>}
            </div>
          </li>
        })}</ol>
        {events.length > PREVIEW && <div className="policy-history-more">
          {!expanded ? <Button type="button" variant="ghost" onClick={() => setExpanded(true)}>Show all {events.length} events</Button>
            : <>
              {shown < events.length && <Button type="button" variant="ghost" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, events.length - shown)} more</Button>}
              <Button type="button" variant="ghost" onClick={() => { setExpanded(false); setShown(PAGE) }}>Show fewer</Button>
            </>}
        </div>}
      </>}
  </section>
}
