import { useRef, type Ref } from 'react'
import { NavLink } from 'react-router'
import { Button } from '@/components/ui/button'
import { useMarkAllRead, useMarkRead, useMinuteClock, useNotificationFeed, useFeedSnapshot, useUnreadCount } from '@/libs/notifications/hooks'
import type { AppNotification } from '@/libs/notifications/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { NotificationList } from './notification-list'
import './notifications.css'

type NotificationPanelProps = {
  open: boolean
  onClose: () => void
  workspaceId: string
  density: 'compact' | 'touch'
  headingRef?: Ref<HTMLHeadingElement>
}

/** The body shared by the desktop popover and the phone sheet. */
export function NotificationPanel({ open, onClose, workspaceId, density, headingRef }: NotificationPanelProps) {
  const { items, query } = useNotificationFeed({}, { enabled: open, pageSize: 20 })
  const { visible, pending, revealPending } = useFeedSnapshot(items, { active: open, isRefreshing: query.isFetching })
  const count = useUnreadCount()
  const markRead = useMarkRead()
  const markAll = useMarkAllRead()
  const now = useMinuteClock(open)
  const scroller = useRef<HTMLDivElement>(null)
  const newest = visible[0]?.createdAt
  const unread = count.data?.count ?? 0
  const failed = query.isError
  const hasList = items.length > 0

  function reveal() {
    revealPending()
    scroller.current?.scrollTo({ top: 0 })
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>('a, button.ntf-link')?.focus())
  }
  function open_(item: AppNotification) {
    if (!item.readAt) markRead.mutate({ ids: [item.id], read: true })
    onClose()
  }

  return <div className="ntf-panel" data-density={density}>
    <div className="ntf-head">
      <h2 ref={headingRef} tabIndex={-1}>Notifications</h2>
      <Button type="button" variant="ghost" size="sm" disabled={!newest || !visible.some((item) => !item.readAt)} onClick={() => newest && markAll.mutate({ upTo: newest })}>Mark all read</Button>
    </div>
    {failed && hasList && <p className="ntf-warning" role="status">Couldn&apos;t refresh. <button type="button" onClick={() => void query.refetch()}>Try again</button></p>}
    <div className="ntf-scroll" ref={scroller}>
      {query.isPending && !failed
        ? <div className="ntf-loading" role="status" aria-label="Loading notifications">{Array.from({ length: 5 }, (_, index) => <div key={index} className="ntf-skeleton"><span /><span /></div>)}</div>
        : failed && !hasList
          ? <div className="ntf-state"><p className="ntf-state-title">Couldn&apos;t load notifications</p><p>Check your connection and try again.</p><Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button></div>
          : !hasList
            ? <div className="ntf-state"><p className="ntf-state-title">No notifications yet</p><p>Invitations, workspace changes and Zentra updates will show up here.</p></div>
            : <NotificationList items={visible} density={density} now={now} workspaceId={workspaceId} onOpen={open_} onSetRead={(item, read) => markRead.mutate({ ids: [item.id], read })} />}
    </div>
    {pending.length > 0 && <button type="button" className="ntf-pill" onClick={reveal}>{pending.length === 1 ? '1 new notification' : `${pending.length} new notifications`}</button>}
    <div className="sr-only" role="status" aria-live="polite">{pending.length > 0 ? (pending.length === 1 ? '1 new notification' : `${pending.length} new notifications`) : ''}</div>
    {(hasList || unread > 0) && <div className="ntf-foot"><NavLink to={withWorkspaceId('/notifications', workspaceId)} onClick={onClose}>View all notifications</NavLink></div>}
  </div>
}
