import type { ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import { CheckStatusIcon, PullRequestChecks } from '@/components/pull-request-checks'
import { PullRequestJobLog } from '@/components/pull-request-job-log'
import { ChecksSkeleton } from '@/components/pull-request-skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { formatDuration } from '@/libs/repositories/format'
import { githubUrl, visibleText, type useWorkflowChecks } from '@/libs/repositories/scanner'
import type { CheckStatus, PullRequestCheck, PullRequestStatus, ReviewRequest } from '@/libs/repositories/types'

const statuses: Record<string, { icon: CheckStatus; label: string }> = {
  success: { icon: 'success', label: 'Successful' },
  failure: { icon: 'failure', label: 'Failed' },
  cancelled: { icon: 'cancelled', label: 'Cancelled' },
  skipped: { icon: 'skipped', label: 'Skipped' },
  neutral: { icon: 'neutral', label: 'Neutral' },
  queued: { icon: 'queued', label: 'Queued' },
  pending: { icon: 'queued', label: 'Pending' },
  requested: { icon: 'queued', label: 'Requested' },
  waiting: { icon: 'queued', label: 'Waiting' },
  in_progress: { icon: 'in_progress', label: 'In progress' },
  timed_out: { icon: 'failure', label: 'Timed out' },
  action_required: { icon: 'failure', label: 'Action required' },
  startup_failure: { icon: 'failure', label: 'Startup failed' },
  stale: { icon: 'failure', label: 'Stale' },
}

function Progress({ item }: { item: { status: string; conclusion?: string | null; duration_seconds?: number | null } }) {
  const key = item.status === 'completed' ? item.conclusion ?? 'completed' : item.status
  const status = Object.hasOwn(statuses, key) ? statuses[key] : { icon: 'neutral' as const, label: visibleText(key.replaceAll('_', ' ')) }
  return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
    <CheckStatusIcon status={status.icon} />{status.label}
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
  const runs = checks.data?.head_sha === request.headSha ? checks.data.runs : []
  const jobs = new Map(runs.flatMap((run) => run.jobs.map((job) => [job.id, { job, run }] as const)))
  const jobCount = jobs.size
  const missingPermissions = status?.permissions.missing.some((permission) => permission === 'checks' || permission === 'statuses')
  const showDiagram = status && (status.checks.length > 0 || status.checksTruncated || missingPermissions || (!canViewLogs && !runs.length))
  // The diagram comes first: until the live status answers, nothing is drawn where it will go.
  const awaitingStatus = statusLoading && !status
  const requestChecksUrl = `${request.url}/checks`
  const errorAction = { label: 'Try again', onClick: () => void checks.refetch() }

  function jobActions(check: PullRequestCheck) {
    const found = check.jobId == null ? undefined : jobs.get(check.jobId)
    if (!found) return null
    return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {found.job.status === 'completed' && canViewLogs && <PullRequestJobLog request={request} job={found.job} workflow={found.run.name} />}
      <PipelineGithubLink href={found.run.html_url}>Open run on GitHub</PipelineGithubLink>
    </div>
  }

  if (awaitingStatus) return <ChecksSkeleton />

  return <>
    {showDiagram && <PullRequestChecks status={status} requestUrl={request.url} checkActions={jobActions} />}
    {checks.isError && (checks.data || status
      ? <StateNotice kind="error" message="Workflow jobs couldn’t refresh." action={errorAction} />
      : <StateView kind="error" size="section" title="Checks couldn’t load" description="GitHub Actions is temporarily unavailable." action={errorAction} />)}
    {runs.length > 0 && <section aria-labelledby="workflow-heading" className="mb-8 min-w-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="workflow-heading" className="text-lg font-medium">Workflow runs on <code className="text-sm">{request.headSha.slice(0, 7)}</code></h2>
        {!showDiagram && <PipelineGithubLink href={requestChecksUrl}>View all on GitHub</PipelineGithubLink>}
      </div>
      <p role="status" className="mb-2 text-xs text-muted-foreground">{jobCount} {jobCount === 1 ? 'job' : 'jobs'} in {runs.length} workflow {runs.length === 1 ? 'run' : 'runs'}</p>
      <ul className="divide-y border-y">
        {runs.map((run) => <li key={run.id} className="py-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="font-medium">{visibleText(run.name)}</h3>
            <Progress item={run} />
            <span className="text-xs text-muted-foreground">Run #{run.id}{run.run_attempt > 1 && ` · Attempt ${run.run_attempt}`}</span>
            <PipelineGithubLink href={run.html_url}>{run.status !== 'completed' ? 'Watch live on GitHub' : 'Open run on GitHub'}</PipelineGithubLink>
          </div>
          <ul className="mt-2 ml-3 space-y-1 border-l pl-3">
            {run.jobs.map((job) => <li key={job.id}>
              <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-sm font-medium">{visibleText(job.name)}</span>
                <Progress item={job} />
                {job.status === 'completed' && canViewLogs && <PullRequestJobLog request={request} job={job} workflow={run.name} />}
                {job.status === 'in_progress' && <PipelineGithubLink href={job.html_url}>Watch live on GitHub</PipelineGithubLink>}
              </div>
              {job.status !== 'completed' && job.steps.length > 0 && <ol aria-label={`Steps for ${visibleText(job.name)}`} className="mb-2 ml-2 space-y-2 border-l pl-3">
                {job.steps.map((step) => <li key={step.number} className="flex flex-wrap items-baseline gap-x-3 text-sm">
                  <span>{visibleText(step.name)}</span><Progress item={step} />
                </li>)}
              </ol>}
            </li>)}
          </ul>
          {run.too_many_jobs && <PipelineGithubLink href={run.html_url}>See remaining jobs on GitHub</PipelineGithubLink>}
        </li>)}
      </ul>
      {checks.data?.too_many_runs && <PipelineGithubLink href={requestChecksUrl}>See remaining runs on GitHub</PipelineGithubLink>}
    </section>}
    {!runs.length && !status?.checks.length && (!checks.isError || status) && (canViewLogs && checks.isPending
      ? <ChecksSkeleton />
      : canViewLogs && !status?.checksTruncated && !missingPermissions && <StateView kind="empty" size="section" title="No checks reported" description="No checks have reported for the latest commit." />)}
  </>
}
