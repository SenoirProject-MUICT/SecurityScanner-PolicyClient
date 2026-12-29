import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Megaphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError } from '@/libs/api/client'
import { announcementKeys, announcements, hasAnnouncementFeed } from '@/libs/announcements/api'
import { announcementSource, importantAnnouncements, selectAnnouncements } from '@/libs/announcements/selection'
import type { Announcement, CurrentAnnouncements } from '@/libs/announcements/types'
import { formatMonthDay, formatShortDateTime } from '@/libs/format'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { AnnouncementIllustration } from './announcement-illustration'
import { AnnouncementContent } from './announcement-content'
import { showAnnouncementToast } from './announcement-toast'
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
  const pathRef = useRef(location.pathname)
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
  const important = importantAnnouncements(items, currentTime)
  const importantTotal = important.length
  const linePosition = line ? important.findIndex((item) => item.id === line.id) : -1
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

  useEffect(() => {
    pathRef.current = location.pathname
  }, [location.pathname])

  const receipt = useMutation({
    mutationFn: announcements.acknowledge,
    onError(failure) {
      if (!(failure instanceof ApiError) || failure.status !== 409) return
      // A version conflict means the announcement changed; read the latest before another try.
      void client.invalidateQueries({ queryKey: ['announcements', 'current'] })
      if (requestedId) void client.invalidateQueries({ queryKey: announcementKeys.detail(requestedId) })
    },
    async onSuccess(response, item) {
      const acknowledgedAt = response?.acknowledgedAt ?? new Date().toISOString()
      const confirm = (value: Announcement) => value.id === item.id && value.version === item.version
        ? { ...value, needsAcknowledgement: false, acknowledgedAt }
        : value
      await client.cancelQueries({ queryKey: ['announcements', 'current'] })
      client.setQueriesData<CurrentAnnouncements>({ queryKey: ['announcements', 'current'] }, (value) =>
        value ? { items: value.items.map(confirm) } : value)
      client.setQueryData<Announcement>(announcementKeys.detail(item.id), (value) => value && confirm(value))
      if (shown?.id === item.id) {
        if (opened?.automatic) setAdvance((count) => count + 1)
        close()
      }
      if (item.level === 'normal') {
        showAnnouncementToast({
          title: 'Closed',
          description: 'Find it again in the bell.',
          actionLabel: 'Show again',
          onAction: () => {
            receipt.reset()
            setOpened({ id: item.id, path: pathRef.current, automatic: false })
          },
        })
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
    setOpened({ id: item.id, path: pathRef.current, automatic: false })
  }

  const error = receipt.error instanceof Error ? receipt.error.message : 'Try again in a moment.'
  const canAcknowledge = shown?.state === 'active' && Date.parse(shown.endsAt) > currentTime && shown.needsAcknowledgement
  const expiredUnread = Boolean(shown && shown.level === 'important' && shown.state === 'active' && shown.needsAcknowledgement && !canAcknowledge)
  const shownPosition = shown && shown.level === 'important' ? important.findIndex((item) => item.id === shown.id) : -1
  const writerName = shown?.createdByName || (shown?.scope === 'platform' ? 'Platform owner' : 'Workspace owner')
  const lineMeta = `${line?.createdByName || (line ? announcementSource(line) : '')}, until ${line ? formatMonthDay(line.endsAt) : ''}${importantTotal > 1 && linePosition >= 0 ? ` · ${linePosition + 1} of ${importantTotal}` : ''}`

  return <>
    {line && <section className="announcement-line" aria-label="Important announcement">
      <div className="announcement-line-inner">
        <span className="announcement-level"><Megaphone aria-hidden="true" />Important</span>
        <div className="announcement-line-text">
          <strong>{line.headline}</strong>
          <span>{lineMeta}</span>
        </div>
        {!line.needsAcknowledgement && <span className="announcement-confirmed"><Check aria-hidden="true" />Confirmed</span>}
        {line.needsAcknowledgement
          ? <Button size="sm" aria-disabled={receipt.isPending} onClick={() => open(line)}>Read</Button>
          : <Button size="sm" variant="outline" className="announcement-open" aria-disabled={receipt.isPending} onClick={() => open(line)}>Open</Button>}
      </div>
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
      <DialogContent className="announcement-dialog announcement-reader" data-automatic={opened?.automatic ? 'true' : undefined} initialFocus={readerTitle} showCloseButton={!canAcknowledge || shown?.level !== 'important'}>
        {shown ? <>
          <div className="announcement-reader-body">
            {shown.level === 'important' && <div className="announcement-reader-header"><AnnouncementIllustration /><span className="announcement-level"><Megaphone aria-hidden="true" />Important</span></div>}
            <DialogTitle ref={readerTitle} tabIndex={-1} className="announcement-title">{shown.headline}</DialogTitle>
            <DialogDescription className="sr-only">Announcement from {announcementSource(shown)}</DialogDescription>
            <AnnouncementContent item={shown} />
          </div>
          {canAcknowledge && <footer className="announcement-reader-footer">
            <div>
              {shown.level === 'important' && <p className="announcement-quiet">
                {importantTotal > 1 && shownPosition >= 0 && <strong>{shownPosition + 1} of {importantTotal}. </strong>}
                {writerName} sees {shown.scope === 'platform' ? 'how many have confirmed' : 'who has confirmed'}.
              </p>}
              {receipt.isError && receipt.variables?.id === shown.id && <p className="announcement-error" role="alert">Couldn’t save your response. {error}</p>}
            </div>
            <Button aria-disabled={receipt.isPending} onClick={() => { if (!receipt.isPending) receipt.mutate(shown) }}>{shown.level === 'important' ? 'I have read this' : 'Got it'}</Button>
          </footer>}
          {!canAcknowledge && shown.level === 'important' && shown.state === 'active' && !shown.needsAcknowledgement && <footer className="announcement-reader-footer">
            <p className="announcement-quiet announcement-confirmed-note">
              <Check aria-hidden="true" />
              <span>{shown.acknowledgedAt ? `You confirmed on ${formatShortDateTime(shown.acknowledgedAt)}` : 'You confirmed.'}</span>
            </p>
            <Button variant="outline" onClick={() => { receipt.reset(); close() }}>Close</Button>
          </footer>}
          {expiredUnread && <footer className="announcement-reader-footer">
            <p className="announcement-quiet">This announcement has ended.</p>
            <Button variant="outline" onClick={() => { receipt.reset(); close() }}>Close</Button>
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
