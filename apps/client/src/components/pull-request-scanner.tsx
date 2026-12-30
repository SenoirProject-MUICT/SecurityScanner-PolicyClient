import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
  scanAfter, scanAgain, scanAgainFailure, scanAgainText, scanRunUrl, useScanAgainCooldown, useScanAgainFollow, useScanFindings, useScanReviewPeople,
  useScanReviews, verdictLabels, visibleText, type CheckJob, type ScanAgainMessage, type ScanFinding, type ScanRun, type usePullRequestScans,
} from '@/libs/repositories/scanner'
import { SCAN_STALLED_AFTER_MS, scanCanBeRunAgain, scanIsStalled } from '@/libs/repositories/scan-stalled'
import type { ReviewRequest } from '@/libs/repositories/types'
import { useScannerStatus } from '@/libs/scanner/hooks'

const SEVERITY_KEYS = {
  info: 'pullRequests.severity.info', low: 'pullRequests.severity.low', medium: 'pullRequests.severity.medium',
  high: 'pullRequests.severity.high', critical: 'pullRequests.severity.critical',
} as const

function severityWord(value: string, t: TFunction<'reviews'>) {
  return Object.hasOwn(SEVERITY_KEYS, value) ? t(SEVERITY_KEYS[value as keyof typeof SEVERITY_KEYS]) : visibleText(value)
}

function advisoryReason(scan: ScanRun, defaultBranch: string, t: TFunction<'reviews'>) {
  const branch = visibleText(defaultBranch)
  switch (scan.advisory_reason) {
    case 'workflow_changed':
      return t('pullRequests.scanner.advisory.workflowChanged', { path: visibleText(scan.workflow_path), branch })
    case 'fork':
      return t('pullRequests.scanner.advisory.fork')
    case 'workflow_only_on_branch':
      return t('pullRequests.scanner.advisory.workflowOnlyOnBranch', { branch })
    case 'base_changed':
      return t('pullRequests.scanner.advisory.baseChanged')
    case 'opened_after_scan':
      return t('pullRequests.scanner.advisory.openedAfterScan')
    case 'trust_off':
      return t('pullRequests.scanner.advisory.trustOff')
    case 'workflow_unverified_dependencies':
      return t('pullRequests.scanner.advisory.unverifiedDependencies')
    default:
      return t('pullRequests.scanner.advisory.default')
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
  const { t } = useTranslation('reviews')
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
    if (sameAttempt && observed.verdict) toast(t('pullRequests.scanner.scanFinished', { verdict: verdictLabels[observed.verdict] }), { id: `scan-finished:${observed.id}` })
  }, [follow, observed, sameAttempt, track, tracking, t])

  function refreshScan() {
    void scans.refetch()
    void client.invalidateQueries({ queryKey: repositoryQueryKeys.pullRequestStatus(request.workspaceId, request.id) })
    void client.invalidateQueries({ queryKey: ['workflow-checks', request.workspaceId, request.id] })
  }

  function staticNotice(run: ScanRun) {
    if (run !== candidate || request.state !== 'open' || !connected) return
    if (run.status !== 'completed' && !scanIsStalled(run)) return
    if (run.advisory_reason === 'base_changed') return scanAgainText(SCAN_AGAIN_BASE_CHANGED)
    if (run.authority !== 'trusted') return
    if (!canReview) return scanAgainText(SCAN_AGAIN_FORBIDDEN)
    const limit = scanAgainLimit(run, runs)
    return (limit ? scanAgainText(limit) : undefined) ?? activeFailure?.inline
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
        advisoryReason({ ...target, advisory_reason: code as ScanRun['advisory_reason'] }, defaultBranch, t))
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
  }}><RefreshCw aria-hidden="true" />{t('pullRequests.scanAgainButton')}</Button>
  const review = useScanReviews(request, canReview && current?.verdict === 'review')
  const currentReview = review.data?.find((item) => item.scan_run_id === current?.id && !item.superseded_at)
  const reviewerId = currentReview?.decision ? currentReview.decided_by : currentReview?.assignee_id
  const people = useScanReviewPeople(request.workspaceId, Boolean(reviewerId))
  const reviewer = reviewerId ? people.data?.members.find((member) => member.userId === reviewerId)?.name : undefined
  const retry = { label: t('pullRequests.tryAgain'), onClick: () => void scans.refetch() }
  const scanner = useScannerStatus({ id: request.repositoryId, name: request.repositoryFullName.split('/').pop() ?? '' })
  const showLoading = useLoadingIndicator(scans.isPending)
  const loading = <LoadingStatus visible={showLoading} label={t('pullRequests.scanner.loading')} className="mb-6 space-y-4 rounded-lg border p-4">
    <Skeleton className="h-5 w-48 max-w-full" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-10 w-full" />
  </LoadingStatus>

  if (scans.isPending || showLoading) return loading
  // An empty list left from an earlier read proves nothing once reading fails.
  if (scans.isError && (!scans.data || (!runs.length && !isScanning && scanner.status?.status !== 'not_set_up'))) return <StateView kind="error" size="section" title={t('pullRequests.scanner.loadFailed')}
    description={t('pullRequests.scanner.unavailable')} action={retry} />
  if (!runs.length && !isScanning) {
    // Without a scanner there is nothing to wait for and nothing to say.
    if (scanner.status?.status === 'not_set_up') return null
    if (scanner.isLoading || scans.importCheck === 'first') return loading
    return <p role="status" className="mb-8 text-sm text-muted-foreground">
      {scans.importCheck === 'running' ? t('pullRequests.scanner.checking') : t('pullRequests.scanner.noneYet')}
    </p>
  }

  let reviewStatus: string | undefined
  if (current?.verdict === 'review') {
    if (currentReview?.decision) reviewStatus = t('pullRequests.scanner.reviewed', {
      decision: currentReview.decision === 'safe' ? t('pullRequests.decision.safe') : t('pullRequests.decision.risky'),
      by: reviewer ? t('pullRequests.scanner.byReviewer', { name: visibleText(reviewer) }) : '',
    })
    else if (review.isError || !canReview) reviewStatus = t('pullRequests.scanner.reviewStatusUnavailable')
    else if (review.isPending) reviewStatus = t('pullRequests.scanner.loadingReviewStatus')
    else reviewStatus = reviewer ? t('pullRequests.scanner.waitingReviewer', { name: visibleText(reviewer) }) : t('pullRequests.scanner.waitingReview')
  }

  return <section ref={region} tabIndex={-1} aria-label={t('pullRequests.scanner.securityScan')} className="mb-8 min-w-0 space-y-3 [overflow-wrap:anywhere]">
    {scans.isError && <StateNotice kind="error" message={t('pullRequests.scanner.refreshFailed')} action={retry} />}
    {activeRerun ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm" role="status">
      <ScannerVerdict verdict="scanning" />
      {activeRerun.startedBy && <span className="text-muted-foreground">
        {visibleText(activeRerun.startedBy)}, {relativeTimeShort(activeRerun.at).replace('Just now', 'just now')}
      </span>}
      <PipelineGithubLink href={activeRerun.url}>{t('pullRequests.scanner.followGithub')}</PipelineGithubLink>
    </div> : isScanning && !stalledRun && <div className="flex flex-wrap items-center gap-3 text-sm" role="status"><ScannerVerdict verdict="scanning" /> <span>{t('pullRequests.scanner.inProgress')}</span></div>}
    {stalledRun && stalledRun.authority === 'trusted' && stalledRun !== current && <div className="rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">{t('pullRequests.scanner.stalledNotice')}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <PipelineGithubLink href={scanRunUrl(request, stalledRun.provider_run_id)}>{t('pullRequests.scanner.viewOnGithub')}</PipelineGithubLink>
        {action}
      </div>
      {stalledNotice && <p className="mt-2 flex items-start gap-2 text-muted-foreground">
        {stalledNotice === scanAgainText(SCAN_AGAIN_FORBIDDEN) ? <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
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
      <summary className="cursor-pointer py-3 text-sm font-medium">{t(history.length === 1 ? 'pullRequests.scanner.earlierRunsOne' : 'pullRequests.scanner.earlierRunsOther', { count: history.length })}</summary>
      <ul className="mb-4 space-y-3">
        {history.map((run) => <li key={run.id}><HistoricalRun request={request} run={run} defaultBranch={defaultBranch} /></li>)}
      </ul>
    </details>}
  </section>
}

function HistoricalRun({ request, run, defaultBranch }: { request: ReviewRequest; run: ScanRun; defaultBranch: string }) {
  const { t } = useTranslation('reviews')
  const [expanded, setExpanded] = useState(false)
  return <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer py-2 text-sm">{t('pullRequests.scanner.runHeading', { id: run.provider_run_id, attempt: run.run_attempt })}</summary>
    {expanded && <ScannerRun request={request} scan={run} defaultBranch={defaultBranch} historical />}
  </details>
}

function ScannerRun({ request, scan, defaultBranch, reviewStatus, job, historical, preceding, action, notice }: {
  request: ReviewRequest; scan: ScanRun; defaultBranch: string; reviewStatus?: string; job?: CheckJob
  historical?: boolean; preceding?: boolean; action?: ReactNode; notice?: string
}) {
  const { t } = useTranslation('reviews')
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
      <h2 className="text-lg font-medium">{preceding ? t('pullRequests.scanner.earlierResult') : historical ? t('pullRequests.scanner.earlierScan') : t('pullRequests.scanner.securityScan')}{verdict && <>: <span className="align-middle text-sm"><ScannerVerdict verdict={verdict} /></span></>}</h2>
      <div className="flex flex-wrap items-center gap-3">
        {action}
        {job && job.status === 'completed' && <PullRequestJobLog request={request} job={job} workflow={t('pullRequests.scanner.securityScan')} />}
        <PipelineGithubLink href={scanUrl}>{t('pullRequests.scanner.viewOnGithub')}</PipelineGithubLink>
      </div>
    </div>
    {stalled && <p className="mt-2 text-sm text-muted-foreground">{t('pullRequests.scanner.stalledNotice')}</p>}
    {advisory && notice !== scanAgainText(SCAN_AGAIN_BASE_CHANGED) && <p className="mt-2 text-sm text-muted-foreground"><strong className="font-medium text-foreground">{t('pullRequests.scanner.advisoryLabel')}</strong> · <span>{advisoryReason(scan, defaultBranch, t)}</span></p>}
    {scan.reasons.length > 0 && <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
      {scan.reasons.map((reason, index) => <li key={index}>{visibleText(reason)}</li>)}
    </ul>}
    {notice && <p className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
      {notice === scanAgainText(SCAN_AGAIN_FORBIDDEN) ? <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
      {notice}
    </p>}
    {!historical && !preceding && scan.verdict === 'allow' && scan.blocked_before && <p className="mt-2 flex items-start gap-2 text-sm text-[var(--warning-text)]">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{t('pullRequests.scanner.sameCommitBlocked')}
    </p>}
    {showFindings && <div className="mt-4 border-t pt-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <h3 className="font-medium">{count == null ? t('pullRequests.scanner.findings') : t(count === 1 ? 'pullRequests.scanner.findingOne' : 'pullRequests.scanner.findingOther', { count })}</h3>
        {Object.entries(scan.severity_counts).map(([severity, total]) => <span key={severity} className="text-muted-foreground">{total} {severityWord(severity, t)}</span>)}
      </div>
      {!!Object.keys(scan.category_counts).length && <p className="mt-1 text-xs text-muted-foreground">
        {Object.entries(scan.category_counts).map(([category, total]) => `${visibleText(category)} ${total}`).join(' · ')}
      </p>}
      {reviewStatus && <p className="mt-3 text-sm">{reviewStatus}</p>}
      <LoadingStatus active={count !== 0 && findings.isPending} label={t('pullRequests.scanner.loadingFindings')} className="mt-4"><Skeleton className="h-10 w-full" /></LoadingStatus>
      {findings.isError && <StateNotice className="mt-3" kind="error" message={t('pullRequests.scanner.findingsLoadFailed')} action={{ label: t('pullRequests.tryAgain'), onClick: () => void findings.refetch() }} />}
      {!!files.size && <div className="mt-3 divide-y border-y">
        {[...files.entries()].map(([path, rows], index) => <details key={path} open={index === 0}>
          <summary className="cursor-pointer py-2.5 text-sm"><code>{visibleText(path)}</code><span className="ml-2 text-xs text-muted-foreground">{t(rows.length === 1 ? 'pullRequests.scanner.findingOne' : 'pullRequests.scanner.findingOther', { count: rows.length })}</span></summary>
          <ul className="space-y-3 pb-3 pl-3">
            {rows.map((row, rowIndex) => <li key={rowIndex} className="text-sm">
              <div className="flex flex-wrap gap-x-2"><code className="text-muted-foreground">L{row.line_start}{row.line_end > row.line_start && `–${row.line_end}`}</code><span className="font-medium capitalize">{severityWord(row.severity, t)}</span><code className="text-muted-foreground">{visibleText(row.rule_id)}</code></div>
              <p>{visibleText(row.message)}</p>
              {row.evidence && <pre className="mt-1 border-l pl-2 font-mono text-xs text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{visibleText(row.evidence)}</pre>}
              {row.truncated && <PipelineGithubLink href={scanUrl}>{t('pullRequests.scanner.seeFullFinding')}</PipelineGithubLink>}
            </li>)}
          </ul>
        </details>)}
      </div>}
      {(scan.findings_truncated || (count != null && findings.data && count > findings.data.length)) && <div className="mt-2 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        {findings.data && count != null && <span>{t('pullRequests.scanner.showingFindings', { shown: findings.data.length, total: count })}</span>}
        <PipelineGithubLink href={scanUrl}>{t('pullRequests.scanner.seeAllFindings')}</PipelineGithubLink>
      </div>}
    </div>}
    <p className="mt-3 text-xs text-muted-foreground">
      {!advisory && t('pullRequests.scanner.metaTrusted')}
      {scan.scanner_version && t('pullRequests.scanner.metaScanner', { version: visibleText(scan.scanner_version) })}
      {(scan.policy_version || scan.policy_source) && t('pullRequests.scanner.metaPolicy', { version: visibleText(scan.policy_version ?? scan.policy_source!) })}
      {t('pullRequests.scanner.runHeading', { id: scan.provider_run_id, attempt: scan.run_attempt })}{scan.requested_by_name && t('pullRequests.scanner.metaRequested', { name: visibleText(scan.requested_by_name) })}
    </p>
  </article>
}
