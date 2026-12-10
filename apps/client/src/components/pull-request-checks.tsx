import { useEffect, useState } from 'react'
import { CircleCheck, CircleDashed, CircleMinus, CircleSlash, CircleX, Clock, ExternalLink, LoaderCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/libs/utils'
import { formatDuration } from '@/libs/repositories/format'
import type { CheckStatus, ChecksState, PullRequestCheck, PullRequestStatus } from '@/libs/repositories'

const statusMeta: Record<CheckStatus, { label: string; icon: typeof CircleCheck; tone: string }> = {
  failure: { label: 'Failed', icon: CircleX, tone: 'text-destructive' },
  in_progress: { label: 'In progress', icon: LoaderCircle, tone: 'text-amber-600 dark:text-amber-400' },
  queued: { label: 'Queued', icon: Clock, tone: 'text-amber-600 dark:text-amber-400' },
  cancelled: { label: 'Cancelled', icon: CircleSlash, tone: 'text-muted-foreground' },
  success: { label: 'Successful', icon: CircleCheck, tone: 'text-emerald-600 dark:text-emerald-400' },
  neutral: { label: 'Neutral', icon: CircleMinus, tone: 'text-muted-foreground' },
  skipped: { label: 'Skipped', icon: CircleDashed, tone: 'text-muted-foreground' },
}
// Problems first, then what is still running.
const order = Object.keys(statusMeta) as CheckStatus[]

const summaryMeta: Record<ChecksState, { label: string; status: CheckStatus }> = {
  failure: { label: 'Checks failed', status: 'failure' },
  pending: { label: 'Checks running', status: 'in_progress' },
  success: { label: 'Checks passed', status: 'success' },
}

export function CheckStatusIcon({ status, className }: { status: CheckStatus; className?: string }) {
  const { icon: Icon, tone } = statusMeta[status]
  return <Icon aria-hidden="true" className={cn('size-4 shrink-0', tone, status === 'in_progress' && 'animate-spin', className)} />
}

export function ChecksBadge({ state }: { state: ChecksState }) {
  const { label, status } = summaryMeta[state]
  return <span className="flex items-center gap-1"><CheckStatusIcon status={status} className="size-3.5" />{label}</span>
}

export function PullRequestChecks({ status, requestUrl }: { status: PullRequestStatus; requestUrl: string }) {
  const running = status.checks.some((check) => check.status === 'in_progress' || check.status === 'queued')
  const now = useNow(running)
  const missing = status.permissions.missing.some((name) => name === 'checks' || name === 'statuses')
  const checks = [...status.checks].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.name.localeCompare(b.name))
  const counts = order.map((key) => [checks.filter((check) => check.status === key).length, statusMeta[key].label.toLowerCase()] as const).filter(([count]) => count)

  return <section aria-labelledby="checks-heading" className="mb-8 flex flex-col gap-3">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <h2 id="checks-heading" className="text-lg font-semibold">Checks</h2>
      {checks.length > 0 && <p className="text-sm text-muted-foreground" role="status">
        {status.checksState && <span className="font-medium text-foreground">{summaryMeta[status.checksState].label}: </span>}
        {counts.map(([count, label]) => `${count} ${label}`).join(', ')}
        {running && ' · updates automatically'}
      </p>}
    </div>
    {checks.length === 0
      ? <p className="text-sm text-muted-foreground">{missing ? 'No checks to show. The GitHub App is not yet allowed to read checks, so some may be missing.' : 'No checks have reported for the latest commit.'}</p>
      : <ul className="divide-y rounded-lg border bg-card text-card-foreground">{checks.map((check, index) => <li key={`${check.source}-${check.name}-${index}`}><CheckRow check={check} now={now} /></li>)}</ul>}
    {status.checksTruncated && <p className="text-sm text-muted-foreground">Not every check is listed. <a href={`${requestUrl}/checks`} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">See all on GitHub</a></p>}
  </section>
}

function CheckRow({ check, now }: { check: PullRequestCheck; now: number }) {
  const end = check.completedAt ? Date.parse(check.completedAt) : check.status === 'in_progress' ? now : null
  const duration = check.startedAt && end && check.status !== 'skipped' ? formatDuration(end - Date.parse(check.startedAt)) : null
  const detail = [check.source, check.description].filter(Boolean).join(' · ')
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
    <CheckStatusIcon status={check.status} />
    <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
      <span className="font-medium">{check.name}</span>
      {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
    </span>
    {check.required && <Badge variant="outline">Required</Badge>}
    <span className="text-muted-foreground">{statusMeta[check.status].label}{duration && ` · ${duration}`}</span>
    {check.url && <a href={check.url} target="_blank" rel="noreferrer" aria-label={`Open ${check.name} on GitHub`} className="inline-flex items-center gap-1 rounded text-primary underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">Details<ExternalLink aria-hidden="true" className="size-3.5" /></a>}
  </div>
}

/** Ticks once a second while something is running, so durations count up between refreshes. */
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}
