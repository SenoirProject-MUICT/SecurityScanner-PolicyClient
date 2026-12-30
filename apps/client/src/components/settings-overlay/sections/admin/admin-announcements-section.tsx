import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CalendarClock, CalendarDays, Eye, Ellipsis, Megaphone, Pencil, Users, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { showAnnouncementToast } from '@/components/announcements/announcement-toast'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { platformAnnouncementKeys, platformAnnouncements, type PlatformAnnouncementConfirmations } from '@/libs/announcements/platform-api'
import type { Announcement, AnnouncementState } from '@/libs/announcements/types'
import { formatMonthDay, formatShortDateTime, formatTime } from '@/libs/format'
import { useAuthStore } from '@/stores/auth-store'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { useSettingsParam } from '../../use-settings-param'
import { AdminLostAccess } from './admin-lost-access'
import { PlatformAnnouncementForm } from './platform-announcement-form'
import './admin-announcements.css'

const sections = [
  { state: 'active', labelKey: 'admin.announcements.state.showing', icon: Eye, tone: 'is-show' },
  { state: 'scheduled', labelKey: 'admin.announcements.state.scheduled', icon: CalendarClock, tone: 'is-plan' },
  { state: 'ended', labelKey: 'admin.announcements.state.ended', icon: Archive, tone: 'is-end' },
] satisfies { state: AnnouncementState; labelKey: 'admin.announcements.state.showing' | 'admin.announcements.state.scheduled' | 'admin.announcements.state.ended'; icon: typeof Eye; tone: string }[]

type FormState = { item?: Announcement; reuse?: boolean }

function dateRange(startIso: string, endIso: string, withTime: boolean, t: TFunction<'settings'>) {
  const start = new Date(startIso)
  const end = new Date(endIso)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return ''
  const sameMonth = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()
  const range = sameMonth
    ? t('admin.announcements.dateRange', { start: formatMonthDay(start), end: formatMonthDay(end).split(' ').pop() ?? '' })
    : t('admin.announcements.dateRange', { start: formatMonthDay(start), end: formatMonthDay(end) })
  if (!withTime) return range
  return formatTime(start) === formatTime(end)
    ? `${range}, ${formatTime(end)}`
    : t('admin.announcements.dateRange', { start: formatShortDateTime(start), end: formatShortDateTime(end) })
}

function endedLabel(item: Announcement, t: TFunction<'settings'>) {
  if (item.endedAt && Date.parse(item.endedAt) < Date.parse(item.startsAt)) {
    return t('admin.announcements.cancelled', { date: formatMonthDay(item.endedAt) })
  }
  return dateRange(item.startsAt, item.endedAt ?? item.endsAt, false, t)
}

function countLabel(item: Announcement, t: TFunction<'settings'>, data?: PlatformAnnouncementConfirmations) {
  if (data && typeof data.confirmedCount === 'number' && typeof data.totalUsers === 'number') {
    return t(item.level === 'important' ? 'admin.announcements.countConfirmed' : 'admin.announcements.countClosed', { count: data.confirmedCount, total: data.totalUsers })
  }
  return t(item.level === 'important' ? 'admin.announcements.whoConfirmed' : 'admin.announcements.whoClosed')
}

export default function AdminAnnouncementsSection() {
  const { t } = useTranslation('settings')
  const author = useAuthStore((state) => state.user?.name) || t('admin.announcements.ownerFallback')
  const { showSection } = useSettingsParam()
  const client = useQueryClient()
  const [form, setForm] = useState<FormState | null>(null)
  const [confirmations, setConfirmations] = useState<Announcement | null>(null)
  const [action, setAction] = useState<{ item: Announcement; kind: 'end' | 'delete' } | null>(null)
  const list = useQuery({
    queryKey: platformAnnouncementKeys.list(),
    queryFn: ({ signal }) => platformAnnouncements.list(signal),
    refetchInterval: 30_000,
    retry: false,
  })

  async function refresh() {
    await client.invalidateQueries({ queryKey: ['announcements'] })
  }

  const change = useMutation({
    async mutationFn({ item, kind }: NonNullable<typeof action>) {
      if (kind === 'end') await platformAnnouncements.end(item.id)
      else await platformAnnouncements.delete(item.id)
    },
    async onSuccess() {
      await refresh()
      setAction(null)
    },
  })

  const items = list.data?.items ?? []
  const canManage = list.data?.canManage === true
  const forbidden = list.error instanceof ApiError && list.error.status === HttpStatus.Forbidden
  const showing = items.filter((item) => item.state === 'active')
  const confirmationQueries = useQueries({
    queries: showing.map((item) => ({
      queryKey: platformAnnouncementKeys.confirmations(item.id, item.version),
      queryFn: ({ signal }: { signal: AbortSignal }) => platformAnnouncements.confirmations(item.id, signal),
      enabled: canManage,
      retry: false,
    })),
  })
  const countById = new Map(showing.map((item, index) => [item.id, confirmationQueries[index]?.data]))
  const confirmationItem = confirmations ? items.find((item) => item.id === confirmations.id) ?? confirmations : null
  const header = <SectionHeader section={sectionById('admin-announcements')} />

  if (forbidden || (list.data && !canManage)) {
    return <>{header}<AdminLostAccess /></>
  }

  return <>
    {header}
    <LoadingStatus active={list.isLoading} label={t('admin.announcements.loading')}><div className="announcement-loading" aria-hidden="true">
      {[0, 1, 2].map((row) => <div key={row} className="announcement-loading-row">
        <Skeleton className="h-4 w-64 max-w-[70%]" />
        <Skeleton className="h-4 w-full max-w-[560px]" />
        <Skeleton className="h-3 w-28" />
      </div>)}
    </div></LoadingStatus>
    {list.isError && !list.data && <StateView kind="error" size="section" headingLevel={3} title={t('admin.announcements.loadErrorTitle')} description={t('admin.announcements.loadErrorBody')} action={{ label: t('admin.announcements.tryAgain'), onClick: () => void list.refetch() }} />}
    {list.isError && list.data && <p role="status" className="announcement-error">{t('admin.announcements.refreshError')} <button className="underline" onClick={() => void list.refetch()}>{t('admin.announcements.tryAgain')}</button></p>}
    {canManage && !items.length && <StateView kind="empty" size="section" headingLevel={3} title={t('admin.announcements.emptyTitle')} description={t('admin.announcements.emptyBody')} action={{ label: t('admin.announcements.write'), icon: Pencil, onClick: () => setForm({}) }} />}
    {canManage && items.length > 0 && <div className="announcement-platform-write">
      <Button onClick={() => setForm({})}><Pencil data-icon="inline-start" />{t('admin.announcements.write')}</Button>
    </div>}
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
              {item.level === 'important' && <span><Megaphone aria-hidden="true" /><b>{t('admin.announcements.important')}</b></span>}
              {state === 'active' && <button type="button" className="announcement-count-link" onClick={() => setConfirmations(item)}>
                <Users aria-hidden="true" />{countLabel(item, t, countById.get(item.id))}
              </button>}
              {state === 'active' && <span><CalendarDays aria-hidden="true" />{t('admin.announcements.until', { time: formatShortDateTime(item.endsAt) })}</span>}
              {state === 'scheduled' && <span><CalendarDays aria-hidden="true" />{dateRange(item.startsAt, item.endsAt, true, t)}</span>}
              {state === 'ended' && <span><CalendarDays aria-hidden="true" />{endedLabel(item, t)}</span>}
            </div>
          </div>
          <div className="announcement-actions">
            {state === 'ended' ? <Button size="sm" variant="outline" onClick={() => setForm({ item, reuse: true })}>{t('admin.announcements.useAgain')}</Button> : <>
              <Button size="sm" variant="outline" onClick={() => setForm({ item })}>{t('admin.announcements.edit')}</Button>
              {state === 'active' && <Button size="sm" variant="outline" onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>{t('admin.announcements.endNow')}</Button>}
            </>}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="announcement-more" aria-label={t('admin.announcements.moreActions', { headline: item.headline })} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setConfirmations(item)}>{t(item.level === 'important' ? 'admin.announcements.whoConfirmed' : 'admin.announcements.whoClosed')}</DropdownMenuItem>
                {state === 'scheduled' && <DropdownMenuItem onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>{t('admin.announcements.endNow')}</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="announcement-danger-item" onClick={() => { change.reset(); setAction({ item, kind: 'delete' }) }}>{t('admin.announcements.delete')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>)}</ul>
      </section>
    })}
    {canManage && items.length > 0 && <p className="announcement-platform-note">
      {t('admin.announcements.note')} <button type="button" className="announcement-platform-link" onClick={() => showSection('admin-maintenance')}>{t('admin.announcements.maintenanceMode')}</button>.
    </p>}
    {canManage && form && <PlatformAnnouncementForm existing={form.item} reuse={form.reuse} author={author} onClose={() => setForm(null)} onSave={async (value) => {
      const saved = form.item && !form.reuse
        ? await platformAnnouncements.update(form.item.id, value)
        : await platformAnnouncements.create(value)
      await refresh()
      if (!(form.item && !form.reuse) && saved?.state === 'active') {
        showAnnouncementToast({ title: t('admin.announcements.showingToast') })
      }
    }} />}
    {canManage && confirmationItem && <PlatformConfirmationDialog item={confirmationItem} onClose={() => setConfirmations(null)} />}
    {canManage && action && <Dialog open onOpenChange={(open) => { if (!open && !change.isPending) setAction(null) }}>
      <DialogContent className="announcement-dialog" layer="nested">
        <DialogTitle>{t(action.kind === 'delete' ? 'admin.announcements.deleteTitle' : 'admin.announcements.endTitle')}</DialogTitle>
        <DialogDescription>{t(action.kind === 'delete' ? 'admin.announcements.deleteBody' : 'admin.announcements.endBody', { headline: action.item.headline })}</DialogDescription>
        {change.isError && <p className="announcement-error" role="alert">{change.error.message}</p>}
        <div className="announcement-platform-actions">
          <Button variant="outline" disabled={change.isPending} onClick={() => setAction(null)}>{t('admin.announcements.cancel')}</Button>
          <Button variant={action.kind === 'delete' ? 'destructive' : 'default'} aria-disabled={change.isPending} onClick={() => { if (!change.isPending) change.mutate(action) }}>{t(action.kind === 'delete' ? 'admin.announcements.deleteAnnouncement' : 'admin.announcements.endNow')}</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </>
}

function PlatformConfirmationDialog({ item, onClose }: { item: Announcement; onClose: () => void }) {
  const { t } = useTranslation('settings')
  const query = useQuery({
    queryKey: platformAnnouncementKeys.confirmations(item.id, item.version),
    queryFn: ({ signal }) => platformAnnouncements.confirmations(item.id, signal),
    retry: false,
  })
  const important = item.level === 'important'
  const doneWord = t(important ? 'admin.announcements.doneConfirmed' : 'admin.announcements.doneClosed')
  const title = query.data
    ? t(important ? 'admin.announcements.countConfirmed' : 'admin.announcements.countClosed', { count: query.data.confirmedCount, total: query.data.totalUsers })
    : t(important ? 'admin.announcements.whoConfirmed' : 'admin.announcements.whoClosed')
  const remaining = query.data ? Math.max(0, query.data.totalUsers - query.data.confirmedCount) : 0
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="announcement-dialog announcement-people-dialog" layer="nested" showCloseButton={false}>
      <div className="announcement-form-head">
        <div>
          <DialogTitle className="announcement-form-title">{title}</DialogTitle>
          <DialogDescription className="announcement-people-subtitle">{item.headline}</DialogDescription>
        </div>
        <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" className="announcement-close" />} aria-label={t('admin.announcements.close')}><X aria-hidden="true" /></DialogClose>
      </div>
      <div className="announcement-people-body">
        <LoadingStatus active={query.isLoading} label={t('admin.announcements.loadingResponses')}><Skeleton className="h-28 w-full" /></LoadingStatus>
        {query.isError && <StateView kind="error" size="section" headingLevel={3} title={t('admin.announcements.responsesError')} action={{ label: t('admin.announcements.tryAgain'), onClick: () => void query.refetch() }} />}
        {query.data && <>
          <p className="announcement-quiet">{t(important ? 'admin.announcements.onlyNumbersConfirmed' : 'admin.announcements.onlyNumbersClosed')}</p>
          <ul className="announcement-people announcement-platform-counts">
            <li><b>{doneWord}</b><span>{query.data.confirmedCount}</span></li>
            <li><b>{t('admin.announcements.notYet')}</b><span>{remaining}</span></li>
          </ul>
        </>}
      </div>
      <div className="announcement-form-foot">
        <Button type="button" variant="outline" className="announcement-foot-button" onClick={onClose}>{t('admin.announcements.close')}</Button>
      </div>
    </DialogContent>
  </Dialog>
}
