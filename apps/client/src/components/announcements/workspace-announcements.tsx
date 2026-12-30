import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('settings')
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
          title: t('announcements.workspace.closed'),
          actionLabel: t('announcements.workspace.showAgain'),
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

  const error = receipt.error instanceof Error ? receipt.error.message : t('announcements.workspace.error')
  const canAcknowledge = shown?.state === 'active' && Date.parse(shown.endsAt) > currentTime && shown.needsAcknowledgement
  const expiredUnread = Boolean(shown && shown.level === 'important' && shown.state === 'active' && shown.needsAcknowledgement && !canAcknowledge)
  const shownPosition = shown && shown.level === 'important' ? important.findIndex((item) => item.id === shown.id) : -1
  const writerName = shown?.createdByName || t(shown?.scope === 'platform' ? 'announcements.workspace.authorPlatform' : 'announcements.workspace.authorWorkspace')
  const lineMeta = `${t('announcements.workspace.untilMeta', { name: line?.createdByName || (line ? announcementSource(line) : ''), date: line ? formatMonthDay(line.endsAt) : '' })}${importantTotal > 1 && linePosition >= 0 ? t('announcements.workspace.positionSuffix', { position: linePosition + 1, total: importantTotal }) : ''}`

  const showLoading = useLoadingIndicator(current.isLoading)
  return <>
    {line && <section className="announcement-line" aria-label={t('announcements.workspace.lineAria')}>
      <div className="announcement-line-inner">
        <span className="announcement-level"><Megaphone aria-hidden="true" />{t('announcements.workspace.important')}</span>
        <div className="announcement-line-text">
          <strong>{line.headline}</strong>
          <span>{lineMeta}</span>
        </div>
        {!line.needsAcknowledgement && <span className="announcement-confirmed"><Check aria-hidden="true" />{t('announcements.workspace.confirmed')}</span>}
        {line.needsAcknowledgement
          ? <Button size="sm" aria-disabled={receipt.isPending} onClick={() => open(line)}>{t('announcements.workspace.read')}</Button>
          : <Button size="sm" variant="outline" className="announcement-open" aria-disabled={receipt.isPending} onClick={() => open(line)}>{t('announcements.workspace.open')}</Button>}
      </div>
    </section>}
    {children(note && <section className="announcement-note" aria-label={t('announcements.workspace.noteAria')}>
      <AnnouncementIllustration className="announcement-note-illustration" />
      <div>
        <h2>{note.headline}</h2>
        <AnnouncementContent item={note} showLink={false} />
        {receipt.isError && receipt.variables?.id === note.id && !dialogOpen && <p className="announcement-error" role="alert">{t('announcements.workspace.saveError', { reason: error })}</p>}
      </div>
      <div className="announcement-actions">
        <Button size="sm" variant="outline" aria-disabled={receipt.isPending} onClick={() => open(note)}>{t('announcements.workspace.readMore')}</Button>
        <Button size="sm" aria-disabled={receipt.isPending} onClick={() => { if (!receipt.isPending) receipt.mutate(note) }}>{t('announcements.workspace.gotIt')}</Button>
      </div>
    </section>, current.isLoading || showLoading
      ? <LoadingStatus visible={showLoading} label={t('announcements.workspace.loading')}><div className="announcement-shell-loading"><Skeleton className="h-8 w-48" /><Skeleton className="mt-4 h-28 w-full" /></div></LoadingStatus>
      : null)}
    <span role="status" className="sr-only">{line && `${t('announcements.workspace.srLine', { headline: line.headline })} `}{note && t('announcements.workspace.srNote', { headline: note.headline })}</span>
    <Dialog open={dialogOpen} disablePointerDismissal={Boolean(canAcknowledge && shown?.level === 'important')} onOpenChange={(isOpen) => { if (!isOpen && !receipt.isPending) { receipt.reset(); close() } }}>
      <DialogContent className="announcement-dialog announcement-reader" data-automatic={opened?.automatic ? 'true' : undefined} initialFocus={readerTitle} showCloseButton={!canAcknowledge || shown?.level !== 'important'}>
        {shown ? <>
          <div className="announcement-reader-body">
            {shown.level === 'important' && <div className="announcement-reader-header"><AnnouncementIllustration /><span className="announcement-level"><Megaphone aria-hidden="true" />{t('announcements.workspace.important')}</span></div>}
            <DialogTitle ref={readerTitle} tabIndex={-1} className="announcement-title">{shown.headline}</DialogTitle>
            <DialogDescription className="sr-only">{t('announcements.workspace.fromSource', { source: announcementSource(shown) })}</DialogDescription>
            <AnnouncementContent item={shown} />
          </div>
          {canAcknowledge && <footer className="announcement-reader-footer">
            <div>
              {shown.level === 'important' && <p className="announcement-quiet">
                {importantTotal > 1 && shownPosition >= 0 && <strong>{t('announcements.workspace.positionPrefix', { position: shownPosition + 1, total: importantTotal })}</strong>}
                {t(shown.scope === 'platform' ? 'announcements.workspace.seesPlatform' : 'announcements.workspace.seesWorkspace', { writer: writerName })}
              </p>}
              {receipt.isError && receipt.variables?.id === shown.id && <p className="announcement-error" role="alert">{t('announcements.workspace.saveError', { reason: error })}</p>}
            </div>
            <Button aria-disabled={receipt.isPending} onClick={() => { if (!receipt.isPending) receipt.mutate(shown) }}>{shown.level === 'important' ? t('announcements.preview.haveRead') : t('announcements.workspace.gotIt')}</Button>
          </footer>}
          {!canAcknowledge && shown.level === 'important' && shown.state === 'active' && !shown.needsAcknowledgement && <footer className="announcement-reader-footer">
            <p className="announcement-quiet announcement-confirmed-note">
              <Check aria-hidden="true" />
              <span>{shown.acknowledgedAt ? t('announcements.workspace.confirmedOn', { date: formatShortDateTime(shown.acknowledgedAt) }) : t('announcements.workspace.youConfirmed')}</span>
            </p>
            <Button variant="outline" onClick={() => { receipt.reset(); close() }}>{t('announcements.workspace.close')}</Button>
          </footer>}
          {expiredUnread && <footer className="announcement-reader-footer">
            <p className="announcement-quiet">{t('announcements.workspace.ended')}</p>
            <Button variant="outline" onClick={() => { receipt.reset(); close() }}>{t('announcements.workspace.close')}</Button>
          </footer>}
        </> : <div className="announcement-reader-body">
          <DialogTitle ref={readerTitle} tabIndex={-1}>{t('announcements.workspace.dialogTitle')}</DialogTitle>
          <DialogDescription>{detail.isError ? t('announcements.workspace.cantOpen') : t('announcements.workspace.loadingAnnouncement')}</DialogDescription>
          {detail.isError && <Button variant="outline" onClick={() => void detail.refetch()}>{t('announcements.workspace.tryAgain')}</Button>}
        </div>}
      </DialogContent>
    </Dialog>
  </>
}
