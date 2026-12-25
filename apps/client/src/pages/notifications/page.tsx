import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { NotificationList } from '@/components/notifications/notification-list'
import { filterLabel } from '@/libs/notifications/format'
import { useFeedSnapshot, useMarkAllRead, useMarkRead, useMinuteClock, useNotificationFeed, useUnreadCount } from '@/libs/notifications/hooks'
import type { AppNotification, FeedFilters, NotificationCategory } from '@/libs/notifications/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { useWorkspaceStore } from '@/stores/workspace-store'
import '@/components/notifications/notifications.css'
import './page.css'

const CATEGORIES: NotificationCategory[] = ['workspace', 'app', 'account']
const isCategory = (value: string | null): value is NotificationCategory => CATEGORIES.includes(value as NotificationCategory)

/** The last 90 days of notifications, with filters in the URL so a filtered view can be linked. */
export function NotificationsPage() {
  const [params, setParams] = useSearchParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { workspaces } = useWorkspaces()
  const phone = useIsMobile()
  const category = isCategory(params.get('category')) ? (params.get('category') as NotificationCategory) : undefined
  const unreadOnly = params.get('show') === 'unread'
  const workspaceFilter = params.get('workspace') ?? undefined
  const filters = useMemo<FeedFilters>(() => ({ unread: unreadOnly || undefined, category, workspaceId: workspaceFilter }), [unreadOnly, category, workspaceFilter])
  const { items, query } = useNotificationFeed(filters, { enabled: true, pageSize: 30 })
  const { visible, pending, revealPending } = useFeedSnapshot(items, { active: true, key: JSON.stringify(filters) })
  const count = useUnreadCount()
  const markRead = useMarkRead()
  const markAll = useMarkAllRead()
  const now = useMinuteClock(true)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const top = useRef<HTMLDivElement>(null)
  const filtered = unreadOnly || Boolean(category) || Boolean(workspaceFilter)

  useEffect(() => {
    if (!selecting) return
    const leave = (event: KeyboardEvent) => { if (event.key === 'Escape') { setSelecting(false); setSelected(new Set()) } }
    window.addEventListener('keydown', leave)
    return () => window.removeEventListener('keydown', leave)
  }, [selecting])

  function setFilter(name: string, value: string | null) {
    setParams((current) => { const next = new URLSearchParams(current); if (value) next.set(name, value); else next.delete(name); return next }, { replace: true })
  }
  function leaveSelect() { setSelecting(false); setSelected(new Set()) }
  function toggle(id: string) { setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next }) }
  function markSelected(read: boolean) { markRead.mutate({ ids: [...selected], read }); leaveSelect() }
  function reveal() { revealPending(); top.current?.scrollIntoView({ block: 'nearest' }); requestAnimationFrame(() => top.current?.querySelector<HTMLElement>('a, button.ntf-link')?.focus()) }
  async function markAllRead() {
    const newest = visible[0]?.createdAt
    if (!newest) return
    const changed = await markAll.mutateAsync({ upTo: newest, category, workspaceId: workspaceFilter }).catch(() => null)
    if (changed === null) return
    const where = workspaceFilter ? workspaces.find((workspace) => workspace.id === workspaceFilter)?.name : undefined
    toast.success(`Marked ${changed} as read${where ? ` in ${where}` : ''}`)
  }
  const hasUnreadShown = visible.some((item) => !item.readAt)
  const markAllButton = <Button type="button" variant="outline" size="sm" disabled={!hasUnreadShown} onClick={() => void markAllRead()}>Mark all read</Button>
  const failed = query.isError

  return <MainPage className="ntf-page">
    <MainPageHeader title="Notifications" description="The last 90 days." actions={!selecting && items.length > 0 && <>
      <Button type="button" variant="outline" size="sm" onClick={() => setSelecting(true)}>Select</Button>
      {!phone && markAllButton}
    </>} />
    {selecting
      ? <div className="ntf-bar" role="toolbar" aria-label="Selection">
        <span className="ntf-bar-count" aria-live="polite">{selected.size} selected</span>
        <Button type="button" size="sm" disabled={selected.size === 0} onClick={() => markSelected(true)}>Mark as read</Button>
        <Button type="button" variant="outline" size="sm" disabled={selected.size === 0} onClick={() => markSelected(false)}>Mark as unread</Button>
        {phone && markAllButton}
        <Button type="button" variant="ghost" size="sm" onClick={leaveSelect}>Cancel</Button>
      </div>
      : <div className="ntf-filters" role="group" aria-label="Filters">
        <div className="ntf-segment" role="group" aria-label="Show">
          <button type="button" aria-pressed={!unreadOnly} onClick={() => setFilter('show', null)}>All</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => setFilter('show', 'unread')}>Unread{count.data?.count ? <span> {count.data.count}</span> : null}</button>
        </div>
        <label>Category
          <select value={category ?? ''} onChange={(event) => setFilter('category', event.target.value || null)}>
            <option value="">All categories</option>
            {CATEGORIES.map((value) => <option key={value} value={value}>{filterLabel[value]}</option>)}
          </select>
        </label>
        {workspaces.length > 1 && <label>Workspace
          <select value={workspaceFilter ?? ''} onChange={(event) => setFilter('workspace', event.target.value || null)}>
            <option value="">All workspaces</option>
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </label>}
      </div>}
    {failed && items.length > 0 && <p className="ntf-warning" role="status">Couldn&apos;t refresh. <button type="button" onClick={() => void query.refetch()}>Try again</button></p>}
    <div className="ntf-page-list" ref={top}>
      {pending.length > 0 && !selecting && <button type="button" className="ntf-pill" onClick={reveal}>{pending.length === 1 ? '1 new notification' : `${pending.length} new notifications`}</button>}
      <div className="sr-only" role="status" aria-live="polite">{pending.length > 0 ? `${pending.length} new notification${pending.length === 1 ? '' : 's'}` : ''}</div>
      {query.isPending && !failed
        ? <div className="ntf-loading" role="status" aria-label="Loading notifications">{Array.from({ length: 6 }, (_, index) => <div key={index} className="ntf-skeleton"><span /><span /></div>)}</div>
        : failed && items.length === 0
          ? <div className="ntf-state"><p className="ntf-state-title">Couldn&apos;t load notifications</p><p>Check your connection and try again.</p><Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button></div>
          : visible.length === 0
            ? filtered
              ? <div className="ntf-state"><p className="ntf-state-title">{unreadOnly ? 'No unread notifications' : category ? `Nothing in ${filterLabel[category]}` : 'Nothing here'}</p><Button type="button" variant="outline" size="sm" onClick={() => setParams({}, { replace: true })}>Show all</Button></div>
              : <div className="ntf-state"><p className="ntf-state-title">No notifications yet</p><p>Invitations, workspace changes and Zentra updates will show up here.</p></div>
            : <>
              <NotificationList items={visible} density="page" now={now} workspaceId={workspaceId} selectable={selecting} selected={selected} onToggle={toggle}
                onOpen={(item: AppNotification) => { if (!item.readAt) markRead.mutate({ ids: [item.id], read: true }) }}
                onSetRead={(item, read) => markRead.mutate({ ids: [item.id], read })} />
              <div className="ntf-more-row">
                {query.hasNextPage
                  ? <Button type="button" variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading…' : 'Load older'}</Button>
                  : <p>Notifications are kept for 90 days.</p>}
              </div>
            </>}
    </div>
  </MainPage>
}
