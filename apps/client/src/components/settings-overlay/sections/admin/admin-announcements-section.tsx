import { useState } from 'react'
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
  { state: 'active', label: 'Showing', icon: Eye, tone: 'is-show' },
  { state: 'scheduled', label: 'Scheduled', icon: CalendarClock, tone: 'is-plan' },
  { state: 'ended', label: 'Ended', icon: Archive, tone: 'is-end' },
] satisfies { state: AnnouncementState; label: string; icon: typeof Eye; tone: string }[]

type FormState = { item?: Announcement; reuse?: boolean }

function dateRange(startIso: string, endIso: string, withTime: boolean) {
  const start = new Date(startIso)
  const end = new Date(endIso)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return ''
  const sameMonth = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()
  const range = sameMonth
    ? `${formatMonthDay(start)} to ${formatMonthDay(end).split(' ').pop()}`
    : `${formatMonthDay(start)} to ${formatMonthDay(end)}`
  if (!withTime) return range
  return formatTime(start) === formatTime(end)
    ? `${range}, ${formatTime(end)}`
    : `${formatShortDateTime(start)} to ${formatShortDateTime(end)}`
}

function endedLabel(item: Announcement) {
  if (item.endedAt && Date.parse(item.endedAt) < Date.parse(item.startsAt)) {
    return `Cancelled ${formatMonthDay(item.endedAt)}`
  }
  return dateRange(item.startsAt, item.endedAt ?? item.endsAt, false)
}

function countLabel(item: Announcement, data?: PlatformAnnouncementConfirmations) {
  if (data && typeof data.confirmedCount === 'number' && typeof data.totalUsers === 'number') {
    return `${data.confirmedCount} of ${data.totalUsers} ${item.level === 'important' ? 'confirmed' : 'closed it'}`
  }
  return item.level === 'important' ? 'Who confirmed' : 'Who closed it'
}

export default function AdminAnnouncementsSection() {
  const author = useAuthStore((state) => state.user?.name) || 'Platform owner'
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
    {list.isLoading && <LoadingStatus label="Loading announcements"><div className="announcement-loading" aria-hidden="true">
      {[0, 1, 2].map((row) => <div key={row} className="announcement-loading-row">
        <Skeleton className="h-4 w-64 max-w-[70%]" />
        <Skeleton className="h-4 w-full max-w-[560px]" />
        <Skeleton className="h-3 w-28" />
      </div>)}
    </div></LoadingStatus>}
    {list.isError && !list.data && <StateView kind="error" size="section" headingLevel={3} title="Couldn’t load announcements" description="Try loading the announcements for everyone again." action={{ label: 'Try again', onClick: () => void list.refetch() }} />}
    {list.isError && list.data && <p role="status" className="announcement-error">Couldn’t refresh announcements. <button className="underline" onClick={() => void list.refetch()}>Try again</button></p>}
    {canManage && !items.length && <StateView kind="empty" size="section" headingLevel={3} title="No announcements yet" description="Write a short message for everyone in every workspace." action={{ label: 'Write announcement', icon: Pencil, onClick: () => setForm({}) }} />}
    {canManage && items.length > 0 && <div className="announcement-platform-write">
      <Button onClick={() => setForm({})}><Pencil data-icon="inline-start" />Write announcement</Button>
    </div>}
    {canManage && sections.map(({ state, label, icon: Icon, tone }) => {
      const group = items.filter((item) => item.state === state)
      if (!group.length) return null
      return <section key={state} className="announcement-group" aria-label={label}>
        <h2><span className={`announcement-status ${tone}`}><Icon aria-hidden="true" />{label}</span></h2>
        <ul>{group.map((item) => <li key={item.id}>
          <div>
            <h3>{item.headline}</h3>
            {item.details && <p className="announcement-excerpt">{item.details}</p>}
            <div className="announcement-meta">
              {item.level === 'important' && <span><Megaphone aria-hidden="true" /><b>Important</b></span>}
              {state === 'active' && <button type="button" className="announcement-count-link" onClick={() => setConfirmations(item)}>
                <Users aria-hidden="true" />{countLabel(item, countById.get(item.id))}
              </button>}
              {state === 'active' && <span><CalendarDays aria-hidden="true" />Until {formatShortDateTime(item.endsAt)}</span>}
              {state === 'scheduled' && <span><CalendarDays aria-hidden="true" />{dateRange(item.startsAt, item.endsAt, true)}</span>}
              {state === 'ended' && <span><CalendarDays aria-hidden="true" />{endedLabel(item)}</span>}
            </div>
          </div>
          <div className="announcement-actions">
            {state === 'ended' ? <Button size="sm" variant="outline" onClick={() => setForm({ item, reuse: true })}>Use again</Button> : <>
              <Button size="sm" variant="outline" onClick={() => setForm({ item })}>Edit</Button>
              {state === 'active' && <Button size="sm" variant="outline" onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>End now</Button>}
            </>}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" className="announcement-more" aria-label={`More actions for ${item.headline}`} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setConfirmations(item)}>{item.level === 'important' ? 'Who has confirmed' : 'Who closed it'}</DropdownMenuItem>
                {state === 'scheduled' && <DropdownMenuItem onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>End now</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="announcement-danger-item" onClick={() => { change.reset(); setAction({ item, kind: 'delete' }) }}>Delete…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>)}</ul>
      </section>
    })}
    {canManage && items.length > 0 && <p className="announcement-platform-note">
      This only informs. To close Zentra, turn on <button type="button" className="announcement-platform-link" onClick={() => showSection('admin-maintenance')}>Maintenance mode</button>.
    </p>}
    {canManage && form && <PlatformAnnouncementForm existing={form.item} reuse={form.reuse} author={author} onClose={() => setForm(null)} onSave={async (value) => {
      const saved = form.item && !form.reuse
        ? await platformAnnouncements.update(form.item.id, value)
        : await platformAnnouncements.create(value)
      await refresh()
      if (!(form.item && !form.reuse) && saved?.state === 'active') {
        showAnnouncementToast({ title: 'Your announcement is showing' })
      }
    }} />}
    {canManage && confirmationItem && <PlatformConfirmationDialog item={confirmationItem} onClose={() => setConfirmations(null)} />}
    {canManage && action && <Dialog open onOpenChange={(open) => { if (!open && !change.isPending) setAction(null) }}>
      <DialogContent className="announcement-dialog" layer="nested">
        <DialogTitle>{action.kind === 'delete' ? 'Delete this announcement?' : 'End announcement now?'}</DialogTitle>
        <DialogDescription>{action.kind === 'delete'
          ? `“${action.item.headline}” disappears for everyone in every workspace. The audit log keeps a note.`
          : `“${action.item.headline}” will stop showing everywhere and stay in the history.`}</DialogDescription>
        {change.isError && <p className="announcement-error" role="alert">{change.error.message}</p>}
        <div className="announcement-platform-actions">
          <Button variant="outline" disabled={change.isPending} onClick={() => setAction(null)}>Cancel</Button>
          <Button variant={action.kind === 'delete' ? 'destructive' : 'default'} aria-disabled={change.isPending} onClick={() => { if (!change.isPending) change.mutate(action) }}>{action.kind === 'delete' ? 'Delete announcement' : 'End now'}</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </>
}

function PlatformConfirmationDialog({ item, onClose }: { item: Announcement; onClose: () => void }) {
  const query = useQuery({
    queryKey: platformAnnouncementKeys.confirmations(item.id, item.version),
    queryFn: ({ signal }) => platformAnnouncements.confirmations(item.id, signal),
    retry: false,
  })
  const important = item.level === 'important'
  const label = important ? 'confirmed' : 'closed it'
  const doneWord = important ? 'Confirmed' : 'Closed it'
  const title = query.data
    ? `${query.data.confirmedCount} of ${query.data.totalUsers} ${label}`
    : important ? 'Who has confirmed' : 'Who closed it'
  const remaining = query.data ? Math.max(0, query.data.totalUsers - query.data.confirmedCount) : 0
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="announcement-dialog announcement-people-dialog" layer="nested" showCloseButton={false}>
      <div className="announcement-form-head">
        <div>
          <DialogTitle className="announcement-form-title">{title}</DialogTitle>
          <DialogDescription className="announcement-people-subtitle">{item.headline}</DialogDescription>
        </div>
        <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" className="announcement-close" />} aria-label="Close"><X aria-hidden="true" /></DialogClose>
      </div>
      <div className="announcement-people-body">
        {query.isLoading && <LoadingStatus label="Loading responses"><Skeleton className="h-28 w-full" /></LoadingStatus>}
        {query.isError && <StateView kind="error" size="section" headingLevel={3} title="Couldn’t load responses" action={{ label: 'Try again', onClick: () => void query.refetch() }} />}
        {query.data && <>
          <p className="announcement-quiet">Only numbers are shown. You can’t see who {label}.</p>
          <ul className="announcement-people announcement-platform-counts">
            <li><b>{doneWord}</b><span>{query.data.confirmedCount}</span></li>
            <li><b>Not yet</b><span>{remaining}</span></li>
          </ul>
        </>}
      </div>
      <div className="announcement-form-foot">
        <Button type="button" variant="outline" className="announcement-foot-button" onClick={onClose}>Close</Button>
      </div>
    </DialogContent>
  </Dialog>
}
