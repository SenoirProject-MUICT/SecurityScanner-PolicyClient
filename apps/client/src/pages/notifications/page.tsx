import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { NotificationList } from '@/components/notifications/notification-list'
import { filterLabel, notificationPendingLabel } from '@/libs/notifications/format'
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
  const { t, i18n } = useTranslation('errors')
  const language = i18n.language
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
    toast.success(where
      ? t('notifications.page.markedReadIn', { count: changed, workspace: where })
      : t('notifications.page.markedRead', { count: changed }))
  }
  const hasUnreadShown = visible.some((item) => !item.readAt)
  const markAllButton = <Button type="button" variant="outline" size="sm" disabled={!hasUnreadShown} onClick={() => void markAllRead()}>{t('notifications.page.markAllRead')}</Button>
  const failed = query.isError

  return <MainPage className="ntf-page">
    <MainPageHeader title={t('notifications.page.title')} description={t('notifications.page.description')} actions={!selecting && items.length > 0 && <>
      <Button type="button" variant="outline" size="sm" onClick={() => setSelecting(true)}>{t('notifications.page.select')}</Button>
      {!phone && markAllButton}
    </>} />
    {selecting
      ? <div className="ntf-bar" role="toolbar" aria-label={t('notifications.page.selection')}>
        <span className="ntf-bar-count" aria-live="polite">{t(selected.size === 1 ? 'notifications.page.selectedOne' : 'notifications.page.selectedOther', { count: selected.size })}</span>
        <Button type="button" size="sm" disabled={selected.size === 0} onClick={() => markSelected(true)}>{t('notifications.page.markAsRead')}</Button>
        <Button type="button" variant="outline" size="sm" disabled={selected.size === 0} onClick={() => markSelected(false)}>{t('notifications.page.markAsUnread')}</Button>
        {phone && markAllButton}
        <Button type="button" variant="ghost" size="sm" onClick={leaveSelect}>{t('notifications.page.cancel')}</Button>
      </div>
      : <div className="ntf-filters" role="group" aria-label={t('notifications.page.filters')}>
        <div className="ntf-segment" role="group" aria-label={t('notifications.page.show')}>
          <button type="button" aria-pressed={!unreadOnly} onClick={() => setFilter('show', null)}>{t('notifications.page.all')}</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => setFilter('show', 'unread')}>{t('notifications.page.unread')}{count.data?.count ? <span> {count.data.count}</span> : null}</button>
        </div>
        <label>{t('notifications.page.category')}
          <select value={category ?? ''} onChange={(event) => setFilter('category', event.target.value || null)}>
            <option value="">{t('notifications.page.allCategories')}</option>
            {CATEGORIES.map((value) => <option key={value} value={value}>{filterLabel(value, language)}</option>)}
          </select>
        </label>
        {workspaces.length > 1 && <label>{t('notifications.page.workspace')}
          <select value={workspaceFilter ?? ''} onChange={(event) => setFilter('workspace', event.target.value || null)}>
            <option value="">{t('notifications.page.allWorkspaces')}</option>
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </label>}
      </div>}
    {failed && items.length > 0 && <p className="ntf-warning" role="status">{t('notifications.page.refreshFailed')} <button type="button" onClick={() => void query.refetch()}>{t('notifications.page.tryAgain')}</button></p>}
    <div className="ntf-page-list" ref={top}>
      {pending.length > 0 && !selecting && <button type="button" className="ntf-pill" onClick={reveal}>{notificationPendingLabel(pending.length, language)}</button>}
      <div className="sr-only" role="status" aria-live="polite">{pending.length > 0 ? notificationPendingLabel(pending.length, language) : ''}</div>
      {query.isPending && !failed
        ? <div className="ntf-loading" role="status" aria-label={t('notifications.page.loading')}>{Array.from({ length: 6 }, (_, index) => <div key={index} className="ntf-skeleton"><span /><span /></div>)}</div>
        : failed && items.length === 0
          ? <div className="ntf-state"><p className="ntf-state-title">{t('notifications.page.loadFailedTitle')}</p><p>{t('notifications.page.loadFailedBody')}</p><Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t('notifications.page.tryAgain')}</Button></div>
          : visible.length === 0
            ? filtered
              ? <div className="ntf-state"><p className="ntf-state-title">{unreadOnly ? t('notifications.page.noUnread') : category ? t('notifications.page.nothingIn', { category: filterLabel(category, language) }) : t('notifications.page.nothingHere')}</p><Button type="button" variant="outline" size="sm" onClick={() => setParams({}, { replace: true })}>{t('notifications.page.showAll')}</Button></div>
              : <div className="ntf-state"><p className="ntf-state-title">{t('notifications.page.emptyTitle')}</p><p>{t('notifications.page.emptyBody')}</p></div>
            : <>
              <NotificationList items={visible} density="page" now={now} workspaceId={workspaceId} selectable={selecting} selected={selected} onToggle={toggle}
                onOpen={(item: AppNotification) => { if (!item.readAt) markRead.mutate({ ids: [item.id], read: true }) }}
                onSetRead={(item, read) => markRead.mutate({ ids: [item.id], read })} />
              <div className="ntf-more-row">
                {query.hasNextPage
                  ? <Button type="button" variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? t('notifications.page.loadingMore') : t('notifications.page.loadOlder')}</Button>
                  : <p>{t('notifications.page.retention')}</p>}
              </div>
            </>}
    </div>
  </MainPage>
}
