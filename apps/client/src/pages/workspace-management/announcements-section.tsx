import { useState } from 'react'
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

function countLabel(item: Announcement, data?: Confirmations) {
  if (data && typeof data.confirmedCount === 'number' && typeof data.totalMembers === 'number') {
    return `${data.confirmedCount} of ${data.totalMembers} ${item.level === 'important' ? 'confirmed' : 'closed it'}`
  }
  return item.level === 'important' ? 'Who confirmed' : 'Who closed it'
}

export function AnnouncementsSection({ workspaceId }: { workspaceId: string }) {
  const author = useAuthStore((state) => state.user?.name) || 'Workspace owner'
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
      queryKey: announcementKeys.confirmations(workspaceId, item.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => announcements.confirmations(workspaceId, item.id, signal),
      enabled: canManage,
      retry: false,
    })),
  })
  const countById = new Map(showing.map((item, index) => [item.id, confirmationQueries[index]?.data]))

  return <>
    <SettingsPageHeader title="Announcements" description="Tell everyone in this workspace something."
      actions={canManage && items.length > 0 ? <Button onClick={() => setForm({})}><Pencil data-icon="inline-start" />Write announcement</Button> : undefined} />
    {list.isLoading && <LoadingStatus label="Loading announcements"><div className="announcement-loading" aria-hidden="true">
      {[0, 1, 2].map((row) => <div key={row} className="announcement-loading-row">
        <Skeleton className="h-4 w-64 max-w-[70%]" />
        <Skeleton className="h-4 w-full max-w-[560px]" />
        <Skeleton className="h-3 w-28" />
      </div>)}
    </div></LoadingStatus>}
    {list.isError && !list.data && <StateView kind="error" size="section" title="Couldn’t load announcements" description="Try loading your workspace announcements again." action={{ label: 'Try again', onClick: () => void list.refetch() }} />}
    {list.isError && list.data && <p role="status" className="announcement-error">Couldn’t refresh announcements. <button className="underline" onClick={() => void list.refetch()}>Try again</button></p>}
    {list.data && !canManage && <StateView kind="no-access" size="section" title="Only the workspace owner can manage announcements" />}
    {canManage && !items.length && <StateView kind="empty" size="section" title="No announcements yet" description="Write a short message for everyone in this workspace." action={{ label: 'Write announcement', icon: Pencil, onClick: () => setForm({}) }} />}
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
              {state === 'ended' && <>
                <span><CalendarDays aria-hidden="true" />{dateRange(item.startsAt, item.endedAt ?? item.endsAt, false)}</span>
                <span><Users aria-hidden="true" />{item.createdByName}</span>
              </>}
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
    {canManage && form && <AnnouncementForm existing={form.item} reuse={form.reuse} scope="workspace" author={author} members={members} onClose={() => setForm(null)} onSave={async (value) => {
      const saved = form.item && !form.reuse
        ? await announcements.update(workspaceId, form.item.id, value)
        : await announcements.create(workspaceId, value)
      await refresh()
      if (!(form.item && !form.reuse) && saved?.state === 'active') {
        showAnnouncementToast({ title: 'Your announcement is showing' })
      }
    }} />}
    {canManage && confirmations && <ConfirmationList workspaceId={workspaceId} item={confirmations} onClose={() => setConfirmations(null)} />}
    {canManage && action && <Dialog open onOpenChange={(open) => { if (!open && !change.isPending) setAction(null) }}>
      <DialogContent className="announcement-dialog">
        <DialogTitle>{action.kind === 'delete' ? 'Delete this announcement?' : 'End announcement now?'}</DialogTitle>
        <DialogDescription>{action.kind === 'delete' ? `“${action.item.headline}” disappears for everyone.` : `“${action.item.headline}” will stop showing and stay in the history.`}</DialogDescription>
        {change.isError && <p className="announcement-error" role="alert">{change.error.message}</p>}
        <div className="announcement-form-actions">
          <Button variant="outline" disabled={change.isPending} onClick={() => setAction(null)}>Cancel</Button>
          <Button variant={action.kind === 'delete' ? 'destructive' : 'default'} aria-disabled={change.isPending} onClick={() => { if (!change.isPending) change.mutate(action) }}>{action.kind === 'delete' ? 'Delete announcement' : 'End now'}</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </>
}

function ConfirmationList({ workspaceId, item, onClose }: { workspaceId: string; item: Announcement; onClose: () => void }) {
  const query = useQuery({
    queryKey: announcementKeys.confirmations(workspaceId, item.id),
    queryFn: ({ signal }) => announcements.confirmations(workspaceId, item.id, signal),
    retry: false,
  })
  const label = item.level === 'important' ? 'confirmed' : 'closed it'
  const doneWord = item.level === 'important' ? 'Confirmed' : 'Closed it'
  const title = query.data
    ? `${query.data.confirmedCount} of ${query.data.totalMembers} ${label}`
    : item.level === 'important' ? 'Who has confirmed' : 'Who closed the note'
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="announcement-dialog announcement-people-dialog" showCloseButton={false}>
      <div className="announcement-form-head">
        <div>
          <DialogTitle className="announcement-form-title">{title}</DialogTitle>
          <DialogDescription className="announcement-people-subtitle">{item.headline}</DialogDescription>
        </div>
        <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" className="announcement-close" />} aria-label="Close"><X aria-hidden="true" /></DialogClose>
      </div>
      <div className="announcement-people-body">
        {query.isLoading && <LoadingStatus label="Loading responses"><Skeleton className="h-28 w-full" /></LoadingStatus>}
        {query.isError && <StateView kind="error" size="section" title="Couldn’t load responses" action={{ label: 'Try again', onClick: () => void query.refetch() }} />}
        {query.data && <ul className="announcement-who">
          {query.data.unconfirmed.map((member) => <li key={member.userId}>
            <span className="announcement-avatar announcement-avatar-lg" aria-hidden="true">{getInitials(member.displayName)}</span>
            <b>{member.displayName}</b>
            <span className="announcement-who-status is-wait"><CircleDashed aria-hidden="true" />Not yet</span>
            <time />
          </li>)}
          {query.data.confirmed.map((member) => <li key={member.userId}>
            <span className="announcement-avatar announcement-avatar-lg" aria-hidden="true">{getInitials(member.displayName)}</span>
            <b>{member.displayName}</b>
            <span className="announcement-who-status is-on"><CheckCircle2 aria-hidden="true" />{doneWord}</span>
            <time>{formatShortDateTime(member.acknowledgedAt)}</time>
          </li>)}
          <li>
            <span className="announcement-avatar announcement-avatar-lg" aria-hidden="true">{getInitials(item.createdByName)}</span>
            <b>{item.createdByName}</b>
            <span className="announcement-who-status is-on"><CheckCircle2 aria-hidden="true" />Wrote it</span>
            <time />
          </li>
        </ul>}
      </div>
      <div className="announcement-form-foot">
        <Button type="button" variant="outline" className="announcement-foot-button" onClick={onClose}>Close</Button>
      </div>
    </DialogContent>
  </Dialog>
}
