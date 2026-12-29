import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { Download, History } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { saveBlob } from '@/libs/api/download'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { formatDateTime } from '@/libs/platform/format'
import { trainingApi, trainingKey, type DownloadFormat, type TrainingFilters, type TrainingSummary } from '@/libs/training-data/api'
import { count, downloadError, filterLabels, formats, humanize, readFilters, statusLabel, type FilterNames } from './format'

export function TrainingDownloads({ workspaceId, userId, filters, summary, names }: {
  workspaceId: string; userId: string; filters: TrainingFilters; summary?: TrainingSummary; names: FilterNames
}) {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const filterDescriptions = filterLabels(filters, names).map(([, label]) => label)

  async function start(format: DownloadFormat) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setDownloading(true)
    try {
      const blob = await trainingApi.download(workspaceId, filters, format, controller.signal)
      if (!controller.signal.aborted) saveDownload(blob, format)
    } catch (cause) {
      if (!controller.signal.aborted) setError(downloadError(cause))
    } finally {
      request.current = null
      if (!controller.signal.aborted) {
        setDownloading(false)
        void queryClient.invalidateQueries({ queryKey: [...trainingKey(workspaceId, userId), 'downloads'] })
      }
    }
  }

  return <>
    <DropdownMenu>
      <DropdownMenuTrigger ref={trigger} render={<Button aria-busy={downloading} />}>
        <Download aria-hidden="true" />{t('trainingData.downloads.button')}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="training-download-menu">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{summary ? t('trainingData.downloads.menuWithCount', { samples: count(summary.total, 'sample') }) : t('trainingData.downloads.menuNoCount')}</DropdownMenuLabel>
          {formats.map((format) => {
            const eligibleCount = format.id === 'csv' || format.id === 'full' ? summary?.total : summary?.ready_for_fine_tuning
            return <DropdownMenuItem key={format.id} className="training-format-option" disabled={downloading || !eligibleCount} onClick={() => void start(format.id)}>
              <span><strong>{format.name}</strong>{format.id === 'messages' && <span className="training-format-default">{t('trainingData.downloads.default')}</span>}</span>
              <span>{format.description}</span>
            </DropdownMenuItem>
          })}
        </DropdownMenuGroup>
        <p className="training-export-note">
          {filterDescriptions.length ? t('trainingData.downloads.usesFilters', { filters: filterDescriptions.join(', ') }) : t('trainingData.downloads.includesAll')}
          {' '}{t('trainingData.downloads.fineTuningNote')}
          {summary && <> {t('trainingData.downloads.eligible', { samples: count(summary.ready_for_fine_tuning, 'sample') })} {t('trainingData.downloads.excludedIncomplete', { excluded: count(summary.excluded, 'excluded sample'), incomplete: count(summary.incomplete, 'incomplete sample') })}</>}
          {' '}{t('trainingData.downloads.logged')}
        </p>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setHistoryOpen(true)}><History aria-hidden="true" />{t('trainingData.downloads.historyButton')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <DownloadHistory workspaceId={workspaceId} userId={userId} names={names} open={historyOpen} onOpenChange={setHistoryOpen} restoreFocus={() => trigger.current ?? false} />
    {downloading && <span className="sr-only" role="status">{t('trainingData.downloads.preparing')}</span>}
    {error && <div className="training-download-error"><StateNotice kind="error" message={error} /></div>}
  </>
}

function saveDownload(blob: Blob, format: DownloadFormat) {
  const date = new Date().toISOString().slice(0, 10)
  const name = format === 'csv' ? `training-data-${date}.csv` : `training-data-${format}-${date}.jsonl`
  saveBlob(blob, name)
}

function DownloadHistory({ workspaceId, userId, names, open, onOpenChange, restoreFocus }: {
  workspaceId: string; userId: string; names: FilterNames; open: boolean; onOpenChange: (open: boolean) => void; restoreFocus: () => HTMLElement | false
}) {
  const { t } = useTranslation('settings')
  const isPhone = useIsMobile()
  const history = useInfiniteQuery({
    queryKey: [...trainingKey(workspaceId, userId), 'downloads'],
    queryFn: ({ pageParam, signal }) => trainingApi.downloads(workspaceId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: open,
  })
  const entries = history.data?.pages.flatMap((page) => page.items) ?? []
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isPhone ? 'bottom' : 'right'} className="training-sheet" finalFocus={restoreFocus}>
      <SheetHeader>
        <SheetTitle>{t('trainingData.downloads.historyTitle')}</SheetTitle>
        <SheetDescription>{t('trainingData.downloads.historyDescription')}</SheetDescription>
      </SheetHeader>
      <div className="training-sheet-body">
        {history.isPending && <Skeleton className="h-28 w-full" aria-label={t('trainingData.downloads.loadingHistory')} role="status" />}
        {history.isError && !history.data && <StateView kind="error" size="section" title={t('trainingData.downloads.historyError')} action={{ label: t('trainingData.downloads.tryAgain'), onClick: () => void history.refetch() }} />}
        {history.data && entries.length === 0 && <StateView kind="empty" size="section" title={t('trainingData.downloads.emptyTitle')} description={t('trainingData.downloads.emptyDescription')} />}
        {entries.length > 0 && <ul className="training-history-list">
          {entries.map((entry) => {
            const labels = auditFilterLabels(entry.filters, names)
            return <li key={entry.id}>
              <strong>{formats.find(({ id }) => id === entry.format)?.name ?? humanize(entry.format)}</strong>
              <p><span>{entry.actor_name ?? t('trainingData.downloads.unknownUser')}</span> · <time dateTime={entry.created_at}>{formatDateTime(entry.created_at)}</time></p>
              <p>{count(entry.status === 'completed' ? entry.sent_samples ?? entry.sample_count : entry.sample_count, 'sample')} · {statusLabel(entry.status)}</p>
              <p>{labels.length ? labels.join(' · ') : t('trainingData.downloads.noFilters')}</p>
            </li>
          })}
        </ul>}
        {history.isError && history.data && <StateNotice kind="error" message={t('trainingData.downloads.refreshHistory')} action={{ label: t('trainingData.downloads.tryAgain'), onClick: () => void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch()) }} />}
        {history.hasNextPage && !history.isFetchNextPageError && <Button variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{history.isFetchingNextPage ? t('trainingData.downloads.loadingMore') : t('trainingData.downloads.showMore')}</Button>}
      </div>
    </SheetContent>
  </Sheet>
}

function auditFilterLabels(filters: Record<string, unknown>, names: FilterNames) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (typeof value === 'string' || value === true) params.set(key, String(value))
  const from = params.get('decided_from')
  const before = params.get('decided_before')
  if (from) params.set('from_date', from.slice(0, 10))
  if (before) {
    const lastDay = new Date(before)
    if (!Number.isNaN(lastDay.getTime())) {
      lastDay.setUTCDate(lastDay.getUTCDate() - 1)
      params.set('to_date', lastDay.toISOString().slice(0, 10))
    }
  }
  return filterLabels(readFilters(params), names).map(([, label]) => label)
}
