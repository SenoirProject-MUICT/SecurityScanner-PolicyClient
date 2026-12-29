import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CircleAlert, Lock, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { ScanAgainDialog } from '@/components/scan-again-dialog'
import { Button } from '@/components/ui/button'
import { relativeTimeShort } from '@/libs/format'
import { repositoryQueryKeys } from '@/libs/repositories/query-keys'
import { PipelineGithubLink } from '@/components/pull-request-workflows'
import { PullRequestJobLog } from '@/components/pull-request-job-log'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import {
  SCAN_AGAIN_BASE_CHANGED, SCAN_AGAIN_FORBIDDEN, SCAN_AGAIN_RUN_LIMIT, SCAN_AGAIN_TOO_OLD,
  scanAfter, scanAgain, scanAgainFailure, scanRunUrl, useScanAgainCooldown, useScanAgainFollow, useScanFindings, useScanReviewPeople,
  useScanReviews, verdictLabels, visibleText, type CheckJob, type ScanAgainMessage, type ScanFinding, type ScanRun, type usePullRequestScans,
} from '@/libs/repositories/scanner'
import { SCAN_STALLED_AFTER_MS, SCAN_STALLED_NOTICE, scanCanBeRunAgain, scanIsStalled } from '@/libs/repositories/scan-stalled'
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

function scanAgainLimit(scan: ScanRun, runs: ScanRun[]) {
  if (scan.run_attempt >= 51) return SCAN_AGAIN_RUN_LIMIT
  // The 30 days start with the original workflow run, even after a recent attempt.
  const first = runs.find((run) => run.provider_run_id === scan.provider_run_id && run.run_attempt === 1)
  if (first?.started_at && Date.now() - Date.parse(first.started_at) > 30 * 86_400_000) return SCAN_AGAIN_TOO_OLD
}

function useDeadline(deadline: number | undefined) {
  const [elapsed, setElapsed] = useState<number>()
  useEffect(() => {
    if (deadline === undefined) return
    const timer = window.setTimeout(() => setElapsed(deadline), Math.max(0, deadline - Date.now()))
    return () => window.clearTimeout(timer)
  }, [deadline])
  return deadline !== undefined && elapsed !== deadline
}

export function PullRequestScanner({ request, scans, current, defaultBranch, canReview, connected, connectionId, scannerJobs, isScanning }: {
  request: ReviewRequest
  scans: ReturnType<typeof usePullRequestScans>
  current: ScanRun | undefined
  defaultBranch: string
  canReview: boolean
  connected: boolean
  connectionId?: string
  scannerJobs?: ReadonlyMap<string, CheckJob>
  isScanning: boolean
}) {
  const runs = scans.data ?? []
  const advisory = runs.filter((run) => run.authority === 'advisory' && run.head_sha === request.headSha)
  const client = useQueryClient()
  const { data: follow, follow: track } = useScanAgainFollow(request)
  const { cooldown, isWaiting, record } = useScanAgainCooldown(request, connectionId)
  const waitingToRetry = useDeadline(cooldown?.retryAt)
  const [target, setTarget] = useState<ScanRun>()
  const [failure, setFailure] = useState<{ id: string; message: ScanAgainMessage }>()
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const region = useRef<HTMLElement>(null)
  const newest = runs.reduce<ScanRun | undefined>((latest, run) =>
    !latest || run.provider_run_id > latest.provider_run_id
      || (run.provider_run_id === latest.provider_run_id && run.run_attempt > latest.run_attempt) ? run : latest, undefined)
  const candidate = newest?.head_sha === request.headSha ? newest : undefined
  const observed = follow ? scanAfter(runs, request.headSha, follow) : undefined
  const sameAttempt = observed?.provider_run_id === follow?.runId && observed?.run_attempt === follow?.attempt
  // A press whose new attempt never imports stops being followed after the same 30-minute threshold.
  const followExpiry = follow && !observed ? follow.at + SCAN_STALLED_AFTER_MS : undefined
  const followWaiting = useDeadline(followExpiry)
  const followExpired = followExpiry !== undefined && !followWaiting
  const tracking = follow && !followExpired && (!observed || (sameAttempt && observed.status === 'scanning')) ? follow : undefined
  const waitingToCheck = useDeadline(tracking?.message ? tracking.at + 60_000 : undefined)
  const activeFailure = waitingToRetry ? cooldown : failure && (target ?? candidate)?.id === failure.id ? failure.message : undefined
  // A press being followed before its new attempt shows up proves the stalled row is no longer current.
  const trackedAttempt = tracking?.startedBy && (!candidate || tracking.runId > candidate.provider_run_id
    || (tracking.runId === candidate.provider_run_id && tracking.attempt > candidate.run_attempt)) ? tracking : undefined
  const stalledRun = candidate && !trackedAttempt && scanIsStalled(candidate) ? candidate : undefined
  const rerun = trackedAttempt ?? (candidate?.status === 'scanning' && (candidate.requested_by_name || tracking)
    ? {
        runId: candidate.provider_run_id, attempt: candidate.run_attempt,
        url: scanRunUrl(request, candidate.provider_run_id), startedBy: candidate.requested_by_name ?? tracking?.startedBy,
        at: Date.parse(candidate.started_at ?? candidate.created_at),
      }
    : tracking?.startedBy ? tracking : undefined)
  // A stalled scan is no longer followed as active: it shows the calm notice and can be run again.
  const activeRerun = stalledRun ? undefined : rerun
  const earlier = rerun ? runs.find((run) => run.provider_run_id === rerun.runId
    && run.run_attempt < rerun.attempt && run.status === 'completed') : undefined
  const history = runs.filter((run) => run !== current && run !== earlier && run !== stalledRun && !advisory.includes(run))

  useEffect(() => {
    if (followExpired) track(null)
  }, [followExpired, track])

  useEffect(() => {
    if (!follow || !observed || tracking) return
    track(null)
    if (sameAttempt && observed.verdict) toast(`Scan finished: ${verdictLabels[observed.verdict]}`, { id: `scan-finished:${observed.id}` })
  }, [follow, observed, sameAttempt, track, tracking])

  function refreshScan() {
    void scans.refetch()
    void client.invalidateQueries({ queryKey: repositoryQueryKeys.pullRequestStatus(request.workspaceId, request.id) })
    void client.invalidateQueries({ queryKey: ['workflow-checks', request.workspaceId, request.id] })
  }

  function staticNotice(run: ScanRun) {
    if (run !== candidate || request.state !== 'open' || !connected) return
    if (run.status !== 'completed' && !scanIsStalled(run)) return
    if (run.advisory_reason === 'base_changed') return SCAN_AGAIN_BASE_CHANGED
    if (run.authority !== 'trusted') return
    if (!canReview) return SCAN_AGAIN_FORBIDDEN
    return scanAgainLimit(run, runs) ?? activeFailure?.inline
  }

  const canStart = candidate && request.state === 'open' && connected && canReview
    && candidate.authority === 'trusted' && scanCanBeRunAgain(candidate)
    && !isScanning && !activeRerun && !waitingToCheck && staticNotice(candidate) === undefined
  const stalledNotice = stalledRun ? staticNotice(stalledRun) : undefined

  async function submit() {
    if (!target || target.id !== candidate?.id || !canStart || submitting.current || isWaiting()) return
    submitting.current = true
    setPending(true)
    setFailure(undefined)
    try {
      const result = await scanAgain(request, target)
      track({ ...result, at: Date.now() }, result.headSha)
      setTarget(undefined)
      refreshScan()
    } catch (error) {
      const message = scanAgainFailure(error, request, target, (code) =>
        advisoryReason({ ...target, advisory_reason: code as ScanRun['advisory_reason'] }, defaultBranch))
      if ('retryAt' in message) record(message)
      else setFailure({ id: target.id, message })
      if (message.follow) {
        track({ runId: target.provider_run_id, attempt: target.run_attempt + 1,
          url: scanRunUrl(request, target.provider_run_id), at: Date.now(), message: message.text })
        refreshScan()
      } else if (message.inline !== undefined) {
        refreshScan()
      }
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  const dialogOpen = Boolean(target && (pending || activeFailure || (canStart && target.id === candidate.id)))
  const action = canStart && <Button ref={trigger} variant="outline" size="sm" className="max-sm:min-h-11" onClick={() => {
    if (tracking?.message) setFailure(undefined)
    setTarget(candidate)
  }}><RefreshCw aria-hidden="true" />Scan again</Button>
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

  return <section ref={region} tabIndex={-1} aria-label="Security scan" className="mb-8 min-w-0 space-y-3 [overflow-wrap:anywhere]">
    {scans.isError && <StateNotice kind="error" message="Scanner results couldn’t refresh." action={retry} />}
    {activeRerun ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm" role="status">
      <ScannerVerdict verdict="scanning" />
      {activeRerun.startedBy && <span className="text-muted-foreground">
        {visibleText(activeRerun.startedBy)}, {relativeTimeShort(activeRerun.at).replace('Just now', 'just now')}
      </span>}
      <PipelineGithubLink href={activeRerun.url}>Follow on GitHub</PipelineGithubLink>
    </div> : isScanning && !stalledRun && <div className="flex flex-wrap items-center gap-3 text-sm" role="status"><ScannerVerdict verdict="scanning" /> <span>Security scan in progress</span></div>}
    {stalledRun && stalledRun.authority === 'trusted' && stalledRun !== current && <div className="rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">{SCAN_STALLED_NOTICE}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <PipelineGithubLink href={scanRunUrl(request, stalledRun.provider_run_id)}>View on GitHub</PipelineGithubLink>
        {action}
      </div>
      {stalledNotice && <p className="mt-2 flex items-start gap-2 text-muted-foreground">
        {stalledNotice === SCAN_AGAIN_FORBIDDEN ? <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
        {stalledNotice}
      </p>}
    </div>}
    {tracking?.message && !activeRerun && !target && <p className="flex items-start gap-2 text-sm text-muted-foreground" role="status">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{tracking.message}
    </p>}
    {earlier && <ScannerRun key={earlier.id} request={request} scan={earlier} defaultBranch={defaultBranch} preceding />}
    {current && current !== earlier && (!activeRerun || current.status !== 'scanning') && <ScannerRun key={current.id} request={request} scan={current} defaultBranch={defaultBranch} reviewStatus={reviewStatus} job={jobForRun(scannerJobs, current) ?? scannerJobs?.get(String(current.provider_run_id))} action={current === candidate ? action : undefined} notice={staticNotice(current)} />}
    {advisory.map((scan) => <ScannerRun key={scan.id} request={request} scan={scan} defaultBranch={defaultBranch} job={jobForRun(scannerJobs, scan)} notice={staticNotice(scan)} />)}
    <ScanAgainDialog open={dialogOpen && (canReview || pending)} headSha={target?.head_sha ?? ''} pending={pending}
      failure={activeFailure} waiting={waitingToRetry} onClose={() => setTarget(undefined)} onConfirm={() => void submit()}
      finalFocus={() => trigger.current ?? region.current ?? true} />
    {!!history.length && <details className="rounded-lg border px-4" open={current?.requested_by_name ? true : undefined}>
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

function ScannerRun({ request, scan, defaultBranch, reviewStatus, job, historical, preceding, action, notice }: {
  request: ReviewRequest; scan: ScanRun; defaultBranch: string; reviewStatus?: string; job?: CheckJob
  historical?: boolean; preceding?: boolean; action?: ReactNode; notice?: string
}) {
  const advisory = scan.authority === 'advisory'
  const count = scan.finding_count_total
  const completed = scan.status === 'completed'
  const stalled = scanIsStalled(scan)
  const readFindings = completed && count !== 0
  const findings = useScanFindings(request.workspaceId, readFindings ? scan.id : undefined)
  const showFindings = completed && (scan.verdict !== 'error' || (count ?? 0) > 0 || scan.findings_truncated
    || (readFindings && (findings.isPending || findings.isError || Boolean(findings.data?.length))))
  const verdict = scan.verdict ?? (scan.status === 'scanning' && !stalled ? 'scanning' : undefined)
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
      <h2 className="text-lg font-medium">{preceding ? 'Earlier result' : historical ? 'Earlier security scan' : 'Security scan'}{verdict && <>: <span className="align-middle text-sm"><ScannerVerdict verdict={verdict} /></span></>}</h2>
      <div className="flex flex-wrap items-center gap-3">
        {action}
        {job && job.status === 'completed' && <PullRequestJobLog request={request} job={job} workflow="Security scan" />}
        <PipelineGithubLink href={scanUrl}>View on GitHub</PipelineGithubLink>
      </div>
    </div>
    {stalled && <p className="mt-2 text-sm text-muted-foreground">{SCAN_STALLED_NOTICE}</p>}
    {advisory && notice !== SCAN_AGAIN_BASE_CHANGED && <p className="mt-2 text-sm text-muted-foreground"><strong className="font-medium text-foreground">Advisory</strong> · <span>{advisoryReason(scan, defaultBranch)}</span></p>}
    {scan.reasons.length > 0 && <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
      {scan.reasons.map((reason, index) => <li key={index}>{visibleText(reason)}</li>)}
    </ul>}
    {notice && <p className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
      {notice === SCAN_AGAIN_FORBIDDEN ? <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
      {notice}
    </p>}
    {!historical && !preceding && scan.verdict === 'allow' && scan.blocked_before && <p className="mt-2 flex items-start gap-2 text-sm text-[var(--warning-text)]">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />Same commit, two results. An earlier scan was blocked.
    </p>}
    {showFindings && <div className="mt-4 border-t pt-3">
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
      Run #{scan.provider_run_id} · Attempt {scan.run_attempt}{scan.requested_by_name && ` · ${visibleText(scan.requested_by_name)}`}
    </p>
  </article>
}
