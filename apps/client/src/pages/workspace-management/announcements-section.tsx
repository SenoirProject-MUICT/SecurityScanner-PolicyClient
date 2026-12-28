import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CheckCircle2, Clock, Ellipsis, Megaphone, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { AnnouncementForm } from '@/components/announcements/announcement-form'
import { announcementSource } from '@/components/announcements/announcement-content'
import { announcements, announcementKeys } from '@/libs/announcements/api'
import type { Announcement, AnnouncementState } from '@/libs/announcements/types'
import { formatShortDateTime } from '@/libs/format'
import { useAuthStore } from '@/stores/auth-store'
import { SettingsPageHeader } from './settings-page-header'

const sections = [
  { state: 'active', label: 'On', icon: CheckCircle2 },
  { state: 'scheduled', label: 'Scheduled', icon: Clock },
  { state: 'ended', label: 'Ended', icon: Archive },
] satisfies { state: AnnouncementState; label: string; icon: typeof Clock }[]

type FormState = { item?: Announcement; reuse?: boolean }

export function AnnouncementsSection({ workspaceId }: { workspaceId: string }) {
  const author = useAuthStore((state) => state.user?.name) || 'Workspace owner'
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
  return <>
    <SettingsPageHeader title="Announcements" description="Tell everyone in this workspace something."
      actions={canManage && items.length > 0 ? <Button onClick={() => setForm({})}><Pencil data-icon="inline-start" />Write announcement</Button> : undefined} />
    {list.isLoading && <LoadingStatus label="Loading announcements"><Skeleton className="h-36 w-full" /></LoadingStatus>}
    {list.isError && !list.data && <StateView kind="error" size="section" title="Couldn’t load announcements" description="Try loading your workspace announcements again." action={{ label: 'Try again', onClick: () => void list.refetch() }} />}
    {list.isError && list.data && <p role="status" className="announcement-error">Couldn’t refresh announcements. <button className="underline" onClick={() => void list.refetch()}>Try again</button></p>}
    {list.data && !canManage && <StateView kind="no-access" size="section" title="Only the workspace owner can manage announcements" />}
    {canManage && !items.length && <StateView kind="empty" size="section" title="No announcements yet" description="Write a short message for everyone in this workspace." action={{ label: 'Write announcement', icon: Pencil, onClick: () => setForm({}) }} />}
    {canManage && sections.map(({ state, label, icon: Icon }) => {
      const group = items.filter((item) => item.state === state)
      if (!group.length) return null
      return <section key={state} className="announcement-group" aria-label={label}>
        <h2><Icon aria-hidden="true" />{label}</h2>
        <ul>{group.map((item) => <li key={item.id}>
          <div>
            <h3>{item.headline}</h3>
            {item.details && <p className="announcement-excerpt">{item.details}</p>}
            <div className="announcement-meta">
              {item.level === 'important' && <span><Megaphone aria-hidden="true" />Important</span>}
              <span>{announcementSource(item)}</span>
              <span><Clock aria-hidden="true" />{state === 'scheduled' ? `${formatShortDateTime(item.startsAt)} to ` : state === 'ended' ? 'Ended ' : 'Until '}{formatShortDateTime(item.endedAt ?? item.endsAt)}</span>
              <button className="announcement-link" onClick={() => setConfirmations(item)}>{item.level === 'important' ? 'Who confirmed' : 'Who closed it'}</button>
            </div>
          </div>
          <div className="announcement-actions">
            {state === 'ended' ? <Button size="sm" variant="outline" onClick={() => setForm({ item, reuse: true })}>Use again</Button> : <>
              <Button size="sm" variant="outline" onClick={() => setForm({ item })}>Edit</Button>
              {state === 'active' && <Button size="sm" variant="outline" onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>End now</Button>}
            </>}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`More actions for ${item.headline}`} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {state === 'scheduled' && <DropdownMenuItem onClick={() => { change.reset(); setAction({ item, kind: 'end' }) }}>End now</DropdownMenuItem>}
                <DropdownMenuItem onClick={() => { change.reset(); setAction({ item, kind: 'delete' }) }}>Delete</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>)}</ul>
      </section>
    })}
    {canManage && form && <AnnouncementForm existing={form.item} reuse={form.reuse} scope="workspace" author={author} onClose={() => setForm(null)} onSave={async (value) => {
      if (form.item && !form.reuse) await announcements.update(workspaceId, form.item.id, value)
      else await announcements.create(workspaceId, value)
      await refresh()
    }} />}
    {canManage && confirmations && <ConfirmationList workspaceId={workspaceId} item={confirmations} onClose={() => setConfirmations(null)} />}
    {canManage && action && <Dialog open onOpenChange={(open) => { if (!open && !change.isPending) setAction(null) }}>
      <DialogContent className="announcement-dialog">
        <DialogTitle>{action.kind === 'delete' ? 'Delete announcement?' : 'End announcement now?'}</DialogTitle>
        <DialogDescription>{action.kind === 'delete' ? `“${action.item.headline}” will be removed from Zentra.` : `“${action.item.headline}” will stop showing and stay in the history.`}</DialogDescription>
        {change.isError && <p className="announcement-error" role="alert">{change.error.message}</p>}
        <div className="announcement-form-actions">
          <Button variant="outline" disabled={change.isPending} onClick={() => setAction(null)}>Cancel</Button>
          <Button variant={action.kind === 'delete' ? 'destructive' : 'default'} aria-disabled={change.isPending} onClick={() => { if (!change.isPending) change.mutate(action) }}>{action.kind === 'delete' ? 'Delete' : 'End now'}</Button>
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
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="announcement-dialog sm:max-w-lg">
      <DialogTitle className="announcement-title">{item.level === 'important' ? 'Who has confirmed' : 'Who closed the note'}</DialogTitle>
      <DialogDescription>{item.headline}</DialogDescription>
      {query.isLoading && <LoadingStatus label="Loading responses"><Skeleton className="h-28 w-full" /></LoadingStatus>}
      {query.isError && <StateView kind="error" size="section" title="Couldn’t load responses" action={{ label: 'Try again', onClick: () => void query.refetch() }} />}
      {query.data && <>
        <p>{query.data.confirmedCount} of {query.data.totalMembers} {label}</p>
        <ul className="announcement-people">{query.data.confirmed.map((member) => <li key={member.userId}><span>{member.displayName}</span><span>{formatShortDateTime(member.acknowledgedAt)}</span></li>)}</ul>
        {query.data.unconfirmed.length > 0 && <section><h3>Waiting</h3><ul className="announcement-people">{query.data.unconfirmed.map((member) => <li key={member.userId}>{member.displayName}</li>)}</ul></section>}
      </>}
    </DialogContent>
  </Dialog>
}
