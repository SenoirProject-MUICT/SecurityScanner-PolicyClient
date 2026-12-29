import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { CheckStatusIcon, PullRequestChecks } from '@/components/pull-request-checks'
import { PullRequestJobLog } from '@/components/pull-request-job-log'
import { ChecksSkeleton } from '@/components/pull-request-skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { formatDuration } from '@/libs/repositories/format'
import { githubUrl, visibleText, type useWorkflowChecks } from '@/libs/repositories/scanner'
import type { CheckStatus, PullRequestCheck, PullRequestStatus, ReviewRequest } from '@/libs/repositories/types'

const STATUS_ICONS: Record<string, CheckStatus> = {
  success: 'success', failure: 'failure', cancelled: 'cancelled', skipped: 'skipped', neutral: 'neutral',
  queued: 'queued', pending: 'queued', requested: 'queued', waiting: 'queued', in_progress: 'in_progress',
  timed_out: 'failure', action_required: 'failure', startup_failure: 'failure', stale: 'failure',
}
const STATUS_KEYS: Record<string, string> = {
  success: 'pullRequests.workflows.status.success', failure: 'pullRequests.workflows.status.failure',
  cancelled: 'pullRequests.workflows.status.cancelled', skipped: 'pullRequests.workflows.status.skipped',
  neutral: 'pullRequests.workflows.status.neutral', queued: 'pullRequests.workflows.status.queued',
  pending: 'pullRequests.workflows.status.pending', requested: 'pullRequests.workflows.status.requested',
  waiting: 'pullRequests.workflows.status.waiting', in_progress: 'pullRequests.workflows.status.in_progress',
  timed_out: 'pullRequests.workflows.status.timed_out', action_required: 'pullRequests.workflows.status.action_required',
  startup_failure: 'pullRequests.workflows.status.startup_failure', stale: 'pullRequests.workflows.status.stale',
}

function Progress({ item }: { item: { status: string; conclusion?: string | null; duration_seconds?: number | null } }) {
  const { t } = useTranslation('reviews')
  const key = item.status === 'completed' ? item.conclusion ?? 'completed' : item.status
  const icon = STATUS_ICONS[key]
  const label = STATUS_KEYS[key] ? t(STATUS_KEYS[key] as 'pullRequests.workflows.status.success') : visibleText(key.replaceAll('_', ' '))
  return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
    <CheckStatusIcon status={icon ?? 'neutral'} />{label}
    {item.duration_seconds != null && <span>· {formatDuration(item.duration_seconds * 1000)}</span>}
  </span>
}

export function PipelineGithubLink({ href, children }: { href: string; children: ReactNode }) {
  const url = githubUrl(href)
  if (!url) return null
  return <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 w-fit items-center gap-1 rounded text-sm text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 sm:min-h-0">
    {children}<ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
  </a>
}

export function PullRequestWorkflows({ request, status, statusLoading, canViewLogs, checks }: {
  request: ReviewRequest
  status: PullRequestStatus | null
  statusLoading: boolean
  canViewLogs: boolean
  checks: ReturnType<typeof useWorkflowChecks>
}) {
  const { t } = useTranslation('reviews')
  const runs = checks.data?.head_sha === request.headSha ? checks.data.runs : []
  const jobs = new Map(runs.flatMap((run) => run.jobs.map((job) => [job.id, { job, run }] as const)))
  const jobCount = jobs.size
  const missingPermissions = status?.permissions.missing.some((permission) => permission === 'checks' || permission === 'statuses')
  const showDiagram = status && (status.checks.length > 0 || status.checksTruncated || missingPermissions || (!canViewLogs && !runs.length))
  // The diagram comes first: until the live status answers, nothing is drawn where it will go.
  const awaitingStatus = statusLoading && !status
  const requestChecksUrl = `${request.url}/checks`
  const errorAction = { label: t('pullRequests.tryAgain'), onClick: () => void checks.refetch() }

  function jobActions(check: PullRequestCheck) {
    const found = check.jobId == null ? undefined : jobs.get(check.jobId)
    if (!found) return null
    return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {found.job.status === 'completed' && canViewLogs && <PullRequestJobLog request={request} job={found.job} workflow={found.run.name} />}
      <PipelineGithubLink href={found.run.html_url}>{t('pullRequests.workflows.openRun')}</PipelineGithubLink>
    </div>
  }

  if (awaitingStatus) return <ChecksSkeleton />

  return <>
    {showDiagram && <PullRequestChecks status={status} requestUrl={request.url} checkActions={jobActions} />}
    {checks.isError && (checks.data || status
      ? <StateNotice kind="error" message={t('pullRequests.workflows.jobsRefreshFailed')} action={errorAction} />
      : <StateView kind="error" size="section" title={t('pullRequests.workflows.checksLoadFailed')} description={t('pullRequests.workflows.actionsUnavailable')} action={errorAction} />)}
    {runs.length > 0 && <section aria-labelledby="workflow-heading" className="mb-8 min-w-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="workflow-heading" className="text-lg font-medium">{t('pullRequests.workflows.runsOn')} <code className="text-sm">{request.headSha.slice(0, 7)}</code></h2>
        {!showDiagram && <PipelineGithubLink href={requestChecksUrl}>{t('pullRequests.checks.viewAllGithub')}</PipelineGithubLink>}
      </div>
      <p role="status" className="mb-2 text-xs text-muted-foreground">{t(runs.length === 1 ? 'pullRequests.workflows.jobsInRunsOne' : 'pullRequests.workflows.jobsInRunsOther', { jobs: t(jobCount === 1 ? 'pullRequests.workflows.jobOne' : 'pullRequests.workflows.jobOther', { count: jobCount }), count: runs.length })}</p>
      <ul className="divide-y border-y">
        {runs.map((run) => <li key={run.id} className="py-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="font-medium">{visibleText(run.name)}</h3>
            <Progress item={run} />
            <span className="text-xs text-muted-foreground">{t('pullRequests.workflows.runNumber', { id: run.id })}{run.run_attempt > 1 && t('pullRequests.workflows.attempt', { attempt: run.run_attempt })}</span>
            <PipelineGithubLink href={run.html_url}>{run.status !== 'completed' ? t('pullRequests.workflows.watchLive') : t('pullRequests.workflows.openRun')}</PipelineGithubLink>
          </div>
          <ul className="mt-2 ml-3 space-y-1 border-l pl-3">
            {run.jobs.map((job) => <li key={job.id}>
              <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-sm font-medium">{visibleText(job.name)}</span>
                <Progress item={job} />
                {job.status === 'completed' && canViewLogs && <PullRequestJobLog request={request} job={job} workflow={run.name} />}
                {job.status === 'in_progress' && <PipelineGithubLink href={job.html_url}>{t('pullRequests.workflows.watchLive')}</PipelineGithubLink>}
              </div>
              {job.status !== 'completed' && job.steps.length > 0 && <ol aria-label={t('pullRequests.workflows.stepsFor', { name: visibleText(job.name) })} className="mb-2 ml-2 space-y-2 border-l pl-3">
                {job.steps.map((step) => <li key={step.number} className="flex flex-wrap items-baseline gap-x-3 text-sm">
                  <span>{visibleText(step.name)}</span><Progress item={step} />
                </li>)}
              </ol>}
            </li>)}
          </ul>
          {run.too_many_jobs && <PipelineGithubLink href={run.html_url}>{t('pullRequests.workflows.seeRemainingJobs')}</PipelineGithubLink>}
        </li>)}
      </ul>
      {checks.data?.too_many_runs && <PipelineGithubLink href={requestChecksUrl}>{t('pullRequests.workflows.seeRemainingRuns')}</PipelineGithubLink>}
    </section>}
    {!runs.length && !status?.checks.length && (!checks.isError || status) && (canViewLogs && checks.isPending
      ? <ChecksSkeleton />
      : canViewLogs && !status?.checksTruncated && !missingPermissions && <StateView kind="empty" size="section" title={t('pullRequests.checks.noChecksTitle')} description={t('pullRequests.checks.noChecks')} />)}
  </>
}
