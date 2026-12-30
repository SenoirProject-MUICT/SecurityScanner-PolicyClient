import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CalendarClock, CalendarDays, CheckCircle2, CircleDashed, Eye, Ellipsis, Megaphone, Pencil, Users, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { AnnouncementForm } from '@/components/announcements/announcement-form'
import { showAnnouncementToast } from '@/components/announcements/announcement-toast'
import { announcements, announcementKeys } from '@/libs/announcements/api'
import type { Announcement, AnnouncementState, Confirmations } from '@/libs/announcements/types'
import { formatMonthDay, formatShortDateTime, formatTime } from '@/libs/format'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { getInitials } from '@/libs/utils'
import { SettingsPageHeader } from './settings-page-header'

const sections = [
  { state: 'active', labelKey: 'workspace.announcementsSection.state.showing', icon: Eye, tone: 'is-show' },
  { state: 'scheduled', labelKey: 'workspace.announcementsSection.state.scheduled', icon: CalendarClock, tone: 'is-plan' },
  { state: 'ended', labelKey: 'workspace.announcementsSection.state.ended', icon: Archive, tone: 'is-end' },
] satisfies { state: AnnouncementState; labelKey: 'workspace.announcementsSection.state.showing' | 'workspace.announcementsSection.state.scheduled' | 'workspace.announcementsSection.state.ended'; icon: typeof Eye; tone: string }[]

type FormState = { item?: Announcement; reuse?: boolean }

function dateRange(startIso: string, endIso: string, withTime: boolean, t: TFunction<'settings'>) {
  const start = new Date(startIso)
  const end = new Date(endIso)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return ''
  const sameMonth = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()
  const range = sameMonth
    ? t('workspace.announcementsSection.dateRange', { start: formatMonthDay(start), end: formatMonthDay(end).split(' ').pop() ?? '' })
    : t('workspace.announcementsSection.dateRange', { start: formatMonthDay(start), end: formatMonthDay(end) })
  if (!withTime) return range
  return formatTime(start) === formatTime(end)
    ? `${range}, ${formatTime(end)}`
    : t('workspace.announcementsSection.dateRange', { start: formatShortDateTime(start), end: formatShortDateTime(end) })
}

function countLabel(item: Announcement, t: TFunction<'settings'>, data?: Confirmations) {
  if (data && typeof data.confirmedCount === 'number' && typeof data.totalMembers === 'number') {
    return t(item.level === 'important' ? 'workspace.announcementsSection.countConfirmed' : 'workspace.announcementsSection.countClosed', { count: data.confirmedCount, total: data.totalMembers })
  }
  return t(item.level === 'important' ? 'workspace.announcementsSection.whoConfirmed' : 'workspace.announcementsSection.whoClosed')
}

export function AnnouncementsSection({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation('settings')
  const author = useAuthStore((state) => state.user?.name) || t('workspace.announcementsSection.ownerFallback')
  const { workspaces } = useWorkspaces()
  const members = workspaces.find((workspace) => workspace.id === workspaceId)?.memberCount ?? null
  const client = useQueryClient()
  const [form, setForm] = useState<FormState | null>(null)
  const [confirmations, setConfirmations] = useState<Announcement | null>(null)
  const [action, setAction] = useState<{ item: Announcement; kind: 'end' | 'delete' } | null>(null)
  const list = useQuery({
    queryKey: announcementKeys.list(workspaceId),
    queryFn: ({ signal }) => announcements.list(workspaceId, signal),
    refetchInterval: 30_000,
    retry: false,
  })

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: announcementKeys.list(workspaceId) }),
      client.invalidateQueries({ queryKey: announcementKeys.current(workspaceId) }),
      client.invalidateQueries({ queryKey: ['announcements', 'detail'] }),
      client.invalidateQueries({ queryKey: ['announcements', 'confirmations', workspaceId] }),
    ])
  }

  const change = useMutation({
    async mutationFn({ item, kind }: NonNullable<typeof action>) {
      if (kind === 'end') await announcements.end(workspaceId, item.id)
      else await announcements.delete(workspaceId, item.id)
    },
    async onSuccess() {
      await refresh()
      setAction(null)
    },
  })

  const items = list.data?.items ?? []
  const canManage = list.data?.canManage === true
  const showing = items.filter((item) => item.state === 'active')
  const confirmationQueries = useQueries({
    queries: showing.map((item) => ({
      queryKey: announcementKeys.confirmations(workspaceId, item.id, item.version),
      queryFn: ({ signal }: { signal: AbortSignal }) => announcements.confirmations(workspaceId, item.id, signal),
      enabled: canManage,
      retry: false,
    })),
  })
  const countById = new Map(showing.map((item, index) => [item.id, confirmationQueries[index]?.data]))
  const confirmationItem = confirmations ? items.find((item) => item.id === confirmations.id) ?? confirmations : null

  return <>
    <SettingsPageHeader title={t('workspace.announcementsSection.title')} description={t('workspace.announcementsSection.description')}
      actions={canManage && items.length > 0 ? <Button onClick={() => setForm({})}><Pencil data-icon="inline-start" />{t('workspace.announcementsSection.write')}</Button> : undefined} />
    <LoadingStatus active={list.isLoading} label={t('workspace.announcementsSection.loading')}><div className="announcement-loading" aria-hidden="true">
      {[0, 1, 2].map((row) => <div key={row} className="announcement-loading-row">
        <Skeleton className="h-4 w-64 max-w-[70%]" />
        <Skeleton className="h-4 w-full max-w-[560px]" />
        <Skeleton className="h-3 w-28" />
      </div>)}
    </div></LoadingStatus>
    {list.isError && !list.data && <StateView kind="error" size="section" title={t('workspace.announcementsSection.loadErrorTitle')} description={t('workspace.announcementsSection.loadErrorBody')} action={{ label: t('workspace.announcementsSection.tryAgain'), onClick: () => void list.refetch() }} />}
    {list.isError && list.data && <p role="status" className="announcement-error">{t('workspace.announcementsSection.refreshError')} <button className="underline" onClick={() => void list.refetch()}>{t('workspace.announcementsSection.tryAgain')}</button></p>}
    {list.data && !canManage && <StateView kind="no-access" size="section" title={t('workspace.announcementsSection.ownerOnly')} />}
    {canManage && !items.length && <StateView kind="empty" size="section" title={t('workspace.announcementsSection.emptyTitle')} description={t('workspace.announcementsSection.emptyBody')} action={{ label: t('workspace.announcementsSection.write'), icon: Pencil, onClick: () => setForm({}) }} />}
    {canManage && sections.map(({ state, labelKey, icon: Icon, tone }) => {
      const label = t(labelKey)
      const group = items.filter((item) => item.state === state)
      if (!group.length) return null
      return <section key={state} className="announcement-group" aria-label={label}>
        <h2><span className={`announcement-status ${tone}`}><Icon aria-hidden="true" />{label}</span></h2>
        <ul>{group.map((item) => <li key={item.id}>
          <div>
            <h3>{item.headline}</h3>
            {item.details && <p className="announcement-excerpt">{item.details}</p>}
            <div className="announcement-meta">
              {item.level === 'important' && <span><Megaphone aria-hidden="true" /><b>{t('workspace.announcementsSection.important')}</b></span>}
              {state === 'active' && <button type="button" className="announcement-count-link" onClick={() => setConfirmations(item)}>
                <Users aria-hidden="true" />{countLabel(item, t, countById.get(item.id))}
              </button>}
              {state === 'active' && <span><CalendarDays aria-hidden="true" />{t('workspace.announcementsSection.until', { time: formatShortDateTime(item.endsAt) })}</span>}
              {state === 'scheduled' && <span><CalendarDays aria-hidden="true" />{dateRange(item.startsAt, item.endsAt, true, t)}</span>}
              {state === 'ended' && <>
                <span><CalendarDays aria-hidden="true" />{dateRange(item.startsAt, item.endedAt ?? item.endsAt, false, t)}</span>
                <span><Users aria-hidden="true" />{item.createdByName}</span>
              </>}
            </div>
          </div>
          <div className="announcement-actions">
            {state === 'ended' ? <Button size="sm" variant="outline" onClick={() => setForm({ item, reuse: true })}>{t('workspace.announcementsSection.useAgain')}</Button> : <>
              <Button size="sm" variant="outline" onClick={() => setForm({ item })}>{t('workspace.announcementsSection.edit')}</Button>
              {state === 'active' && <Button size="sm" variant="outline" onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>{t('workspace.announcementsSection.endNow')}</Button>}
            </>}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="announcement-more" aria-label={t('workspace.announcementsSection.moreActions', { headline: item.headline })} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setConfirmations(item)}>{t(item.level === 'important' ? 'workspace.announcementsSection.whoConfirmed' : 'workspace.announcementsSection.whoClosed')}</DropdownMenuItem>
                {state === 'scheduled' && <DropdownMenuItem onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>{t('workspace.announcementsSection.endNow')}</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="announcement-danger-item" onClick={() => { change.reset(); setAction({ item, kind: 'delete' }) }}>{t('workspace.announcementsSection.delete')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>)}</ul>
      </section>
    })}
    {canManage && form && <AnnouncementForm existing={form.item} reuse={form.reuse} scope="workspace" author={author} members={members} onClose={() => setForm(null)} onSave={async (value) => {
      const saved = form.item && !form.reuse
        ? await announcements.update(workspaceId, form.item.id, value)
        : await announcements.create(workspaceId, value)
      await refresh()
      if (!(form.item && !form.reuse) && saved?.state === 'active') {
        showAnnouncementToast({ title: t('workspace.announcementsSection.showingToast') })
      }
    }} />}
    {canManage && confirmationItem && <ConfirmationList workspaceId={workspaceId} item={confirmationItem} onClose={() => setConfirmations(null)} />}
    {canManage && action && <Dialog open onOpenChange={(open) => { if (!open && !change.isPending) setAction(null) }}>
      <DialogContent className="announcement-dialog">
        <DialogTitle>{t(action.kind === 'delete' ? 'workspace.announcementsSection.deleteTitle' : 'workspace.announcementsSection.endTitle')}</DialogTitle>
        <DialogDescription>{t(action.kind === 'delete' ? 'workspace.announcementsSection.deleteBody' : 'workspace.announcementsSection.endBody', { headline: action.item.headline })}</DialogDescription>
        {change.isError && <p className="announcement-error" role="alert">{change.error.message}</p>}
        <div className="announcement-form-actions">
          <Button variant="outline" disabled={change.isPending} onClick={() => setAction(null)}>{t('workspace.announcementsSection.cancel')}</Button>
          <Button variant={action.kind === 'delete' ? 'destructive' : 'default'} aria-disabled={change.isPending} onClick={() => { if (!change.isPending) change.mutate(action) }}>{t(action.kind === 'delete' ? 'workspace.announcementsSection.deleteAnnouncement' : 'workspace.announcementsSection.endNow')}</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </>
}

function ConfirmationList({ workspaceId, item, onClose }: { workspaceId: string; item: Announcement; onClose: () => void }) {
  const { t } = useTranslation('settings')
  const query = useQuery({
    queryKey: announcementKeys.confirmations(workspaceId, item.id, item.version),
    queryFn: ({ signal }) => announcements.confirmations(workspaceId, item.id, signal),
    retry: false,
  })
  const doneWord = t(item.level === 'important' ? 'workspace.announcementsSection.doneConfirmed' : 'workspace.announcementsSection.doneClosed')
  const title = query.data
    ? t(item.level === 'important' ? 'workspace.announcementsSection.countConfirmed' : 'workspace.announcementsSection.countClosed', { count: query.data.confirmedCount, total: query.data.totalMembers })
    : t(item.level === 'important' ? 'workspace.announcementsSection.whoConfirmed' : 'workspace.announcementsSection.whoClosedNote')
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="announcement-dialog announcement-people-dialog" showCloseButton={false}>
      <div className="announcement-form-head">
        <div>
          <DialogTitle className="announcement-form-title">{title}</DialogTitle>
          <DialogDescription className="announcement-people-subtitle">{item.headline}</DialogDescription>
        </div>
        <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" className="announcement-close" />} aria-label={t('workspace.announcementsSection.close')}><X aria-hidden="true" /></DialogClose>
      </div>
      <div className="announcement-people-body">
        <LoadingStatus active={query.isLoading} label={t('workspace.announcementsSection.loadingResponses')}><Skeleton className="h-28 w-full" /></LoadingStatus>
        {query.isError && <StateView kind="error" size="section" title={t('workspace.announcementsSection.responsesError')} action={{ label: t('workspace.announcementsSection.tryAgain'), onClick: () => void query.refetch() }} />}
        {query.data && <ul className="announcement-who">
          {query.data.unconfirmed.map((member) => <li key={member.userId}>
            <span className="announcement-avatar announcement-avatar-lg" aria-hidden="true">{getInitials(member.displayName)}</span>
            <b>{member.displayName}</b>
            <span className="announcement-who-status is-wait"><CircleDashed aria-hidden="true" />{t('workspace.announcementsSection.notYet')}</span>
            <time />
          </li>)}
          {query.data.confirmed.map((member) => <li key={member.userId}>
            <span className="announcement-avatar announcement-avatar-lg" aria-hidden="true">{getInitials(member.displayName)}</span>
            <b>{member.displayName}</b>
            <span className="announcement-who-status is-on"><CheckCircle2 aria-hidden="true" />{doneWord}</span>
            <time>{formatShortDateTime(member.acknowledgedAt)}</time>
          </li>)}
        </ul>}
      </div>
      <div className="announcement-form-foot">
        <Button type="button" variant="outline" className="announcement-foot-button" onClick={onClose}>{t('workspace.announcementsSection.close')}</Button>
      </div>
    </DialogContent>
  </Dialog>
}
