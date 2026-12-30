import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { CopyButton } from '@/components/ui/copy-button'
import { useTranslation } from 'react-i18next'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { ApiError } from '@/libs/api/client'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { githubUrl, readJobLog, visibleText, type CheckJob } from '@/libs/repositories/scanner'
import type { ReviewRequest } from '@/libs/repositories/types'

export function PullRequestJobLog({ request, job, workflow }: { request: ReviewRequest; job: CheckJob; workflow: string }) {
  const { t } = useTranslation('reviews')
  const [open, setOpen] = useState(false)
  const mobile = useIsMobile()
  const name = visibleText(job.name)

  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger render={<Button variant="ghost" size="sm" className="min-h-11 sm:min-h-0" aria-label={t('pullRequests.jobLog.viewLogFor', { name })} />}>{t('pullRequests.jobLog.viewLog')}</SheetTrigger>
    <SheetContent side={mobile ? 'bottom' : 'right'} className="max-h-[90dvh] w-full max-w-none sm:max-h-none sm:w-[min(48rem,90vw)] sm:max-w-none">
      <SheetHeader className="pr-12 [overflow-wrap:anywhere]">
        <SheetTitle>{name}</SheetTitle>
        <SheetDescription>{visibleText(workflow)} · {request.headSha.slice(0, 7)}</SheetDescription>
      </SheetHeader>
      {open && <JobLogBody key={`${request.workspaceId}:${request.headSha}:${job.id}`} request={request} job={job} />}
    </SheetContent>
  </Sheet>
}

function JobLogBody({ request, job }: { request: ReviewRequest; job: CheckJob }) {
  const { t } = useTranslation('reviews')
  const logText = useRef<HTMLPreElement>(null)
  const log = useQuery({
    queryKey: ['job-log', request.workspaceId, request.id, request.headSha, job.id],
    queryFn: ({ signal }) => readJobLog(request, job.id, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const url = githubUrl(job.html_url)
  const forbidden = log.error instanceof ApiError && [401, 403].includes(log.error.status)

  const showLoading = useLoadingIndicator(log.isPending)
  if (log.isPending || showLoading) return <LoadingStatus visible={showLoading} label={t('pullRequests.jobLog.loading')} className="space-y-3 px-4 pb-6">
    {[0, 1, 2, 3].map((line) => <Skeleton key={line} className="h-3 w-4/5" />)}
  </LoadingStatus>

  if (log.isError) return <StateView size="section" headingLevel={3} kind={forbidden ? 'no-access' : 'error'}
    title={forbidden ? t('pullRequests.jobLog.denied') : t('pullRequests.jobLog.loadFailed')}
    description={forbidden ? t('pullRequests.jobLog.deniedBody') : t('pullRequests.jobLog.loadFailedBody')}
    action={forbidden ? undefined : { label: t('pullRequests.tryAgain'), onClick: () => void log.refetch() }} />

  return <>
    <div className="flex flex-wrap items-center gap-3 px-4">
      {log.data && <CopyButton variant="outline" size="sm" content={log.data} selectTarget={logText} selectionLabel={t('pullRequests.jobLog.log')} copiedLabel={t('pullRequests.jobLog.copied')}>{t('pullRequests.jobLog.copy')}</CopyButton>}
      {url && <a className="text-primary hover:underline" href={url} target="_blank" rel="noreferrer">{t('pullRequests.jobLog.openFull')}</a>}
    </div>
    {log.data
      ? <pre ref={logText} tabIndex={0} aria-label={t('pullRequests.jobLog.text')} className="mx-4 mb-4 min-h-0 overflow-auto rounded-md border p-3 font-mono text-xs leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{log.data}</pre>
      : <StateView kind="empty" size="section" headingLevel={3} title={t('pullRequests.jobLog.empty')} />}
  </>
}
