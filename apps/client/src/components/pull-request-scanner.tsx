import { useState } from 'react'
import { PipelineGithubLink } from '@/components/pull-request-workflows'
import { PullRequestJobLog } from '@/components/pull-request-job-log'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { useScanFindings, useScanReviewPeople, useScanReviews, visibleText, type CheckJob, type ScanFinding, type ScanRun, type usePullRequestScans } from '@/libs/repositories/scanner'
import type { ReviewRequest } from '@/libs/repositories/types'
import { useScannerStatus } from '@/libs/scanner/hooks'

function advisoryReason(scan: ScanRun, defaultBranch: string) {
  const branch = visibleText(defaultBranch)
  switch (scan.advisory_reason) {
    case 'workflow_changed':
      return `This PR changed the scanner workflow (${visibleText(scan.workflow_path)}), so this result might not be genuine. It will be trusted after the change is merged to ${branch}.`
    case 'fork':
      return "This PR comes from a fork. GitHub doesn't give forks the scanner's secret key, so the scan couldn't run fully."
    case 'workflow_only_on_branch':
      return `The scanner workflow only exists in this PR's branch, not on ${branch}.`
    case 'base_changed':
      return 'After this scan started, the target branch changed or the pull request was reopened, so this result might not be genuine. Push a commit to scan again.'
    case 'opened_after_scan':
      return 'This scan started before the pull request was opened. Push a new commit to scan again.'
    case 'trust_off':
      return 'Trust checks are off for this repository.'
    case 'workflow_unverified_dependencies':
      return "The scanner workflow uses dependencies that couldn't be verified."
    default:
      return 'The scanner could not establish the authority of this run.'
  }
}

const jobForRun = (jobs: ReadonlyMap<string, CheckJob> | undefined, scan: ScanRun) => jobs?.get(`${scan.provider_run_id}:${scan.run_attempt}`)

export function PullRequestScanner({ request, scans, current, defaultBranch, canReview, scannerJobs, isScanning }: {
  request: ReviewRequest
  scans: ReturnType<typeof usePullRequestScans>
  current: ScanRun | undefined
  defaultBranch: string
  canReview: boolean
  scannerJobs?: ReadonlyMap<string, CheckJob>
  isScanning: boolean
}) {
  const runs = scans.data ?? []
  const advisory = runs.filter((run) => run.authority === 'advisory' && run.head_sha === request.headSha)
  const history = runs.filter((run) => run !== current && !advisory.includes(run))
  const review = useScanReviews(request, canReview && current?.verdict === 'review')
  const currentReview = review.data?.find((item) => item.scan_run_id === current?.id && !item.superseded_at)
  const reviewerId = currentReview?.decision ? currentReview.decided_by : currentReview?.assignee_id
  const people = useScanReviewPeople(request.workspaceId, Boolean(reviewerId))
  const reviewer = reviewerId ? people.data?.members.find((member) => member.userId === reviewerId)?.name : undefined
  const retry = { label: 'Try again', onClick: () => void scans.refetch() }
  const scanner = useScannerStatus({ id: request.repositoryId, name: request.repositoryFullName.split('/').pop() ?? '' })
  const loading = <LoadingStatus label="Loading security scan" className="mb-6 space-y-4 rounded-lg border p-4">
    <Skeleton className="h-5 w-48 max-w-full" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-10 w-full" />
  </LoadingStatus>

  if (scans.isPending) return loading
  // An empty list left from an earlier read proves nothing once reading fails.
  if (scans.isError && (!scans.data || (!runs.length && !isScanning && scanner.status?.status !== 'not_set_up'))) return <StateView kind="error" size="section" title="Security scan couldn’t load"
    description="Scanner results are temporarily unavailable." action={retry} />
  if (!runs.length && !isScanning) {
    // Without a scanner there is nothing to wait for and nothing to say.
    if (scanner.status?.status === 'not_set_up') return null
    if (scanner.isLoading || scans.importCheck === 'first') return loading
    return <p role="status" className="mb-8 text-sm text-muted-foreground">
      {scans.importCheck === 'running' ? 'Checking for a security scan…' : 'No security scan for this pull request yet.'}
    </p>
  }

  let reviewStatus: string | undefined
  if (current?.verdict === 'review') {
    if (currentReview?.decision) reviewStatus = `Reviewed: ${currentReview.decision}${reviewer ? `, by ${visibleText(reviewer)}` : ''}`
    else if (review.isError || !canReview) reviewStatus = 'Review status unavailable'
    else if (review.isPending) reviewStatus = 'Loading review status'
    else reviewStatus = reviewer ? `Waiting for review by ${visibleText(reviewer)}` : 'Waiting for review'
  }

  return <section aria-label="Security scan" className="mb-8 min-w-0 space-y-3 [overflow-wrap:anywhere]">
    {scans.isError && <StateNotice kind="error" message="Scanner results couldn’t refresh." action={retry} />}
    {isScanning && <div className="flex flex-wrap items-center gap-3 text-sm" role="status"><ScannerVerdict verdict="scanning" /> <span>Security scan in progress</span></div>}
    {current && <ScannerRun key={current.id} request={request} scan={current} defaultBranch={defaultBranch} reviewStatus={reviewStatus} job={jobForRun(scannerJobs, current) ?? scannerJobs?.get(String(current.provider_run_id))} />}
    {advisory.map((scan) => <ScannerRun key={scan.id} request={request} scan={scan} defaultBranch={defaultBranch} job={jobForRun(scannerJobs, scan)} />)}
    {!!history.length && <details className="rounded-lg border px-4">
      <summary className="cursor-pointer py-3 text-sm font-medium">{history.length} earlier {history.length === 1 ? 'run' : 'runs'}</summary>
      <ul className="mb-4 space-y-3">
        {history.map((run) => <li key={run.id}><HistoricalRun request={request} run={run} defaultBranch={defaultBranch} /></li>)}
      </ul>
    </details>}
  </section>
}

function HistoricalRun({ request, run, defaultBranch }: { request: ReviewRequest; run: ScanRun; defaultBranch: string }) {
  const [expanded, setExpanded] = useState(false)
  return <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer py-2 text-sm">Run #{run.provider_run_id} · Attempt {run.run_attempt}</summary>
    {expanded && <ScannerRun request={request} scan={run} defaultBranch={defaultBranch} historical />}
  </details>
}

function ScannerRun({ request, scan, defaultBranch, reviewStatus, job, historical }: {
  request: ReviewRequest; scan: ScanRun; defaultBranch: string; reviewStatus?: string; job?: CheckJob; historical?: boolean
}) {
  const advisory = scan.authority === 'advisory'
  const count = scan.finding_count_total
  const findings = useScanFindings(request.workspaceId, count !== 0 && scan.status === 'completed' ? scan.id : undefined)
  const verdict = scan.verdict ?? (scan.status === 'scanning' ? 'scanning' : undefined)
  const files = new Map<string, ScanFinding[]>()
  for (const finding of findings.data ?? []) {
    const lines = files.get(finding.path)
    if (lines) lines.push(finding)
    else files.set(finding.path, [finding])
  }
  const repoUrl = request.url.split('/pull/')[0]
  const scanUrl = scan.check_run_id == null
    ? `${repoUrl}/actions/runs/${scan.provider_run_id}`
    : `${request.url}/checks?check_run_id=${scan.check_run_id}`

  return <article className={`rounded-lg border bg-card p-4 sm:p-5 ${advisory ? 'border-dashed' : ''}`}>
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <h2 className="text-lg font-medium">{historical ? 'Earlier security scan' : 'Security scan'}{verdict && <>: <span className="align-middle text-sm"><ScannerVerdict verdict={verdict} /></span></>}</h2>
      <div className="flex flex-wrap items-center gap-3">
        {job && job.status === 'completed' && <PullRequestJobLog request={request} job={job} workflow="Security scan" />}
        <PipelineGithubLink href={scanUrl}>View scan on GitHub</PipelineGithubLink>
      </div>
    </div>
    {advisory && <p className="mt-2 text-sm text-muted-foreground"><strong className="font-medium text-foreground">Advisory</strong> · <span>{advisoryReason(scan, defaultBranch)}</span></p>}
    {scan.reasons.length > 0 && <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
      {scan.reasons.map((reason, index) => <li key={index}>{visibleText(reason)}</li>)}
    </ul>}
    {scan.status === 'completed' && <div className="mt-4 border-t pt-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <h3 className="font-medium">{count == null ? 'Findings' : `${count} ${count === 1 ? 'finding' : 'findings'}`}</h3>
        {Object.entries(scan.severity_counts).map(([severity, total]) => <span key={severity} className="text-muted-foreground">{total} {visibleText(severity)}</span>)}
      </div>
      {!!Object.keys(scan.category_counts).length && <p className="mt-1 text-xs text-muted-foreground">
        {Object.entries(scan.category_counts).map(([category, total]) => `${visibleText(category)} ${total}`).join(' · ')}
      </p>}
      {reviewStatus && <p className="mt-3 text-sm">{reviewStatus}</p>}
      {count !== 0 && findings.isPending && <LoadingStatus label="Loading findings" className="mt-4"><Skeleton className="h-10 w-full" /></LoadingStatus>}
      {findings.isError && <StateNotice className="mt-3" kind="error" message="Findings couldn’t load." action={{ label: 'Try again', onClick: () => void findings.refetch() }} />}
      {!!files.size && <div className="mt-3 divide-y border-y">
        {[...files.entries()].map(([path, rows], index) => <details key={path} open={index === 0}>
          <summary className="cursor-pointer py-2.5 text-sm"><code>{visibleText(path)}</code><span className="ml-2 text-xs text-muted-foreground">{rows.length} {rows.length === 1 ? 'finding' : 'findings'}</span></summary>
          <ul className="space-y-3 pb-3 pl-3">
            {rows.map((row, rowIndex) => <li key={rowIndex} className="text-sm">
              <div className="flex flex-wrap gap-x-2"><code className="text-muted-foreground">L{row.line_start}{row.line_end > row.line_start && `–${row.line_end}`}</code><span className="font-medium capitalize">{visibleText(row.severity)}</span><code className="text-muted-foreground">{visibleText(row.rule_id)}</code></div>
              <p>{visibleText(row.message)}</p>
              {row.evidence && <pre className="mt-1 border-l pl-2 font-mono text-xs text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{visibleText(row.evidence)}</pre>}
              {row.truncated && <PipelineGithubLink href={scanUrl}>See full finding on GitHub</PipelineGithubLink>}
            </li>)}
          </ul>
        </details>)}
      </div>}
      {(scan.findings_truncated || (count != null && findings.data && count > findings.data.length)) && <div className="mt-2 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        {findings.data && count != null && <span>Showing {findings.data.length} of {count} findings.</span>}
        <PipelineGithubLink href={scanUrl}>See all findings on GitHub</PipelineGithubLink>
      </div>}
    </div>}
    <p className="mt-3 text-xs text-muted-foreground">
      {!advisory && 'Trusted · '}
      {scan.scanner_version && `Scanner ${visibleText(scan.scanner_version)} · `}
      {(scan.policy_version || scan.policy_source) && `Policy ${visibleText(scan.policy_version ?? scan.policy_source!)} · `}
      Run #{scan.provider_run_id} · Attempt {scan.run_attempt}
    </p>
  </article>
}
