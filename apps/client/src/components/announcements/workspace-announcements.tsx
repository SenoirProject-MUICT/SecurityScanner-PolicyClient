import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Megaphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { announcementKeys, announcements, hasAnnouncementFeed } from '@/libs/announcements/api'
import { announcementSource, selectAnnouncements } from '@/libs/announcements/selection'
import type { Announcement, CurrentAnnouncements } from '@/libs/announcements/types'
import { formatDayMonth } from '@/libs/format'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { AnnouncementIllustration } from './announcement-illustration'
import { AnnouncementContent } from './announcement-content'
import './announcements.css'

const noAnnouncements: Announcement[] = []

export function WorkspaceAnnouncements({ workspaceId, children }: { workspaceId: string; children: (note: ReactNode, loading: ReactNode) => ReactNode }) {
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const requestedId = params.get('announcement')
  const [opened, setOpened] = useState<{ id: string; path: string; automatic: boolean } | null>(null)
  const [advance, setAdvance] = useState(0)
  const [now, setNow] = useState(Date.now)
  const inspected = useRef<string | undefined>(undefined)
  const readerTitle = useRef<HTMLHeadingElement>(null)
  const client = useQueryClient()
  const currentKey = announcementKeys.current(workspaceId)
  const current = useQuery({
    queryKey: currentKey,
    queryFn: ({ signal }) => announcements.current(workspaceId, signal),
    retry: false,
    refetchInterval: 30_000,
    enabled: Boolean(workspaceId) && hasAnnouncementFeed(),
  })
  const detail = useQuery({
    queryKey: announcementKeys.detail(requestedId ?? ''),
    queryFn: ({ signal }) => announcements.read(requestedId ?? '', signal),
    enabled: Boolean(requestedId),
    retry: false,
  })
  const items = current.data?.items ?? noAnnouncements
  const currentTime = Math.max(now, current.dataUpdatedAt)
  const { line, note, next } = selectAnnouncements(items, currentTime)
  const shown = requestedId ? detail.data : opened?.path === location.pathname ? items.find((item) => item.id === opened.id) : undefined
  const dialogOpen = Boolean(shown || requestedId)
  const onScanReview = /\/security-reviews\/[^/]+$/.test(location.pathname) && !location.pathname.endsWith('/risk-types')
  const onPullRequest = /\/repositories\/[^/]+\/[^/]+$/.test(location.pathname)
  const onReview = onScanReview || onPullRequest

  function close() {
    setOpened(null)
    if (requestedId) {
      const nextParams = new URLSearchParams(params)
      nextParams.delete('announcement')
      setParams(nextParams, { replace: true })
    }
  }

  const receipt = useMutation({
    mutationFn: announcements.acknowledge,
    async onSuccess(_, item) {
      const confirm = (value: Announcement) => value.id === item.id && value.version === item.version
        ? { ...value, needsAcknowledgement: false }
        : value
      await client.cancelQueries({ queryKey: ['announcements', 'current'] })
      client.setQueriesData<CurrentAnnouncements>({ queryKey: ['announcements', 'current'] }, (value) =>
        value ? { items: value.items.map(confirm) } : value)
      client.setQueryData<Announcement>(announcementKeys.detail(item.id), (value) => value && confirm(value))
      if (shown?.id === item.id) {
        if (opened?.automatic) setAdvance((count) => count + 1)
        close()
      }
      void client.invalidateQueries({ queryKey: ['announcements', 'confirmations'] })
    },
  })

  useEffect(() => {
    const ends = items.map((item) => Date.parse(item.endsAt)).filter((end) => end > now)
    if (!ends.length) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, Math.min(...ends) - Date.now() + 1), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [items, now])

  useEffect(() => {
    // Consider a window only on entry, navigation, or after confirming the preceding window.
    if (current.isLoading) return
    const attempt = `${location.pathname}:${advance}`
    if (inspected.current === attempt) return
    const frame = window.requestAnimationFrame(() => {
      inspected.current = attempt
      if (!next || dialogOpen || onReview || useWorkspaceStore.getState().hasUnsavedChanges) return
      if (document.querySelector('[role="dialog"]:not([data-closed]), [role="alertdialog"]:not([data-closed]), dialog[open]')) return
      setOpened({ id: next.id, path: location.pathname, automatic: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [advance, current.isLoading, dialogOpen, location.pathname, next, onReview])

  function open(item: Announcement) {
    if (receipt.isPending) return
    receipt.reset()
    setOpened({ id: item.id, path: location.pathname, automatic: false })
  }

  const error = receipt.error instanceof Error ? receipt.error.message : 'Try again in a moment.'
  const canAcknowledge = shown?.state === 'active' && Date.parse(shown.endsAt) > currentTime && shown.needsAcknowledgement

  return <>
    {line && <section className="announcement-line" aria-label="Important announcement">
      <span className="announcement-level"><Megaphone aria-hidden="true" />Important</span>
      <div className="announcement-line-text">
        <strong>{line.headline}</strong>
        <span>{announcementSource(line)}, until {formatDayMonth(line.endsAt)}</span>
      </div>
      {!line.needsAcknowledgement && <span className="announcement-confirmed"><Check aria-hidden="true" />Confirmed</span>}
      <Button size="sm" variant="outline" aria-disabled={receipt.isPending} onClick={() => open(line)}>Read</Button>
    </section>}
    {children(note && <section className="announcement-note" aria-label="Workspace announcement">
      <AnnouncementIllustration className="announcement-note-illustration" />
      <div>
        <h2>{note.headline}</h2>
        <AnnouncementContent item={note} showLink={false} />
        {receipt.isError && receipt.variables?.id === note.id && !dialogOpen && <p className="announcement-error" role="alert">Couldn’t save your response. {error}</p>}
      </div>
      <div className="announcement-actions">
        <Button size="sm" variant="outline" aria-disabled={receipt.isPending} onClick={() => open(note)}>Read more</Button>
        <Button size="sm" aria-disabled={receipt.isPending} onClick={() => { if (!receipt.isPending) receipt.mutate(note) }}>Got it</Button>
      </div>
    </section>, current.isLoading
      ? <LoadingStatus label="Loading workspace"><div className="announcement-shell-loading"><Skeleton className="h-8 w-48" /><Skeleton className="mt-4 h-28 w-full" /></div></LoadingStatus>
      : null)}
    <span role="status" className="sr-only">{line && `Important announcement: ${line.headline}. `}{note && `Announcement: ${note.headline}.`}</span>
    <Dialog open={dialogOpen} disablePointerDismissal={Boolean(canAcknowledge && shown?.level === 'important')} onOpenChange={(isOpen) => { if (!isOpen && !receipt.isPending) { receipt.reset(); close() } }}>
      <DialogContent className="announcement-dialog announcement-reader sm:max-w-[640px]" initialFocus={readerTitle} showCloseButton={!canAcknowledge || shown?.level !== 'important'}>
        {shown ? <>
          <div className="announcement-reader-body">
            {shown.level === 'important' && <div className="announcement-reader-header"><AnnouncementIllustration /><span className="announcement-level"><Megaphone aria-hidden="true" />Important</span></div>}
            <DialogTitle ref={readerTitle} tabIndex={-1} className="announcement-title">{shown.headline}</DialogTitle>
            <DialogDescription className="sr-only">Announcement from {announcementSource(shown)}</DialogDescription>
            <AnnouncementContent item={shown} />
          </div>
          {canAcknowledge && <footer className="announcement-reader-footer">
            <div>
              {shown.level === 'important' && <p className="announcement-quiet">{shown.scope === 'workspace' ? 'The workspace owner sees who has confirmed.' : 'The platform owner sees how many people have confirmed.'}</p>}
              {receipt.isError && receipt.variables?.id === shown.id && <p className="announcement-error" role="alert">Couldn’t save your response. {error}</p>}
            </div>
            <Button aria-disabled={receipt.isPending} onClick={() => { if (!receipt.isPending) receipt.mutate(shown) }}>{shown.level === 'important' ? 'I have read this' : 'Got it'}</Button>
          </footer>}
        </> : <div className="announcement-reader-body">
          <DialogTitle ref={readerTitle} tabIndex={-1}>Announcement</DialogTitle>
          <DialogDescription>{detail.isError ? 'This announcement couldn’t be opened.' : 'Loading announcement.'}</DialogDescription>
          {detail.isError && <Button variant="outline" onClick={() => void detail.refetch()}>Try again</Button>}
        </div>}
      </DialogContent>
    </Dialog>
  </>
}
