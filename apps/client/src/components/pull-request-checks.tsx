import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, CircleCheck, CircleDashed, CircleMinus, CircleSlash, CircleX, Clock, ExternalLink, LoaderCircle } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/libs/utils'
import { formatDuration } from '@/libs/repositories/format'
import { CHECKS_MIN_HEIGHT } from '@/libs/repositories/layout'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { CheckStatus, ChecksState, PullRequestCheck, PullRequestStatus } from '@/libs/repositories'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'

const statusMeta: Record<CheckStatus, { label: string; icon: typeof CircleCheck; tone: string; bar: string }> = {
  failure: { label: 'Failed', icon: CircleX, tone: 'text-[var(--danger-text)]', bar: 'bg-[var(--danger-text)]' },
  in_progress: { label: 'In progress', icon: LoaderCircle, tone: 'text-[var(--warning-text)]', bar: 'bg-[var(--warning-text)]' },
  queued: { label: 'Queued', icon: Clock, tone: 'text-[var(--warning-text)]', bar: 'bg-[var(--warning-text)]' },
  cancelled: { label: 'Cancelled', icon: CircleSlash, tone: 'text-muted-foreground', bar: 'bg-[var(--border-strong)]' },
  success: { label: 'Successful', icon: CircleCheck, tone: 'text-[var(--success-text)]', bar: 'bg-[var(--success-text)]' },
  neutral: { label: 'Neutral', icon: CircleMinus, tone: 'text-muted-foreground', bar: 'bg-[var(--border-strong)]' },
  skipped: { label: 'Skipped', icon: CircleDashed, tone: 'text-muted-foreground', bar: 'bg-[var(--border-strong)]' },
}
// Worst first: it decides the status shown for a whole stage.
const severity: CheckStatus[] = ['failure', 'cancelled', 'in_progress', 'queued', 'success', 'neutral', 'skipped']
const COLLAPSED_NODES = 5

const summaryMeta: Record<ChecksState, { label: string; status: CheckStatus }> = {
  failure: { label: 'Checks failed', status: 'failure' },
  pending: { label: 'Checks running', status: 'in_progress' },
  success: { label: 'Checks passed', status: 'success' },
}

export function CheckStatusIcon({ status, className }: { status: CheckStatus; className?: string }) {
  const { icon: Icon, tone } = statusMeta[status]
  return <Icon aria-hidden="true" className={cn('size-4 shrink-0', tone, status === 'in_progress' && 'animate-spin motion-reduce:animate-none', className)} />
}

export function ChecksBadge({ state }: { state: ChecksState }) {
  const { label, status } = summaryMeta[state]
  return <span className="flex items-center gap-1"><CheckStatusIcon status={status} className="size-3.5" />{label}</span>
}

type Stage = { name: string; checks: PullRequestCheck[]; status: CheckStatus; done: number }

/** Stages are the checks of one workflow or app, in the order they started. This is start order, not a dependency graph. */
function groupStages(checks: PullRequestCheck[]): Stage[] {
  const started = (check: PullRequestCheck) => (check.startedAt ? Date.parse(check.startedAt) : Number.POSITIVE_INFINITY)
  const bySource = new Map<string, PullRequestCheck[]>()
  for (const check of checks) bySource.set(check.source || 'Other', [...(bySource.get(check.source || 'Other') ?? []), check])
  return [...bySource.entries()]
    .map(([name, members]) => {
      const sorted = [...members].sort((a, b) => started(a) - started(b) || a.name.localeCompare(b.name))
      const status = severity.find((key) => sorted.some((check) => check.status === key)) ?? 'neutral'
      return { name, checks: sorted, status, done: sorted.filter((check) => check.status !== 'queued' && check.status !== 'in_progress').length }
    })
    .sort((a, b) => started(a.checks[0]) - started(b.checks[0]) || a.name.localeCompare(b.name))
}

function durationOf(check: PullRequestCheck, now: number) {
  const end = check.completedAt ? Date.parse(check.completedAt) : check.status === 'in_progress' ? now : null
  return check.startedAt && end && check.status !== 'skipped' ? formatDuration(end - Date.parse(check.startedAt)) : null
}

function summaryOf(checks: PullRequestCheck[], running: boolean) {
  const failed = checks.filter((check) => check.status === 'failure').length
  const done = checks.filter((check) => check.status !== 'queued' && check.status !== 'in_progress').length
  if (failed) return `Failed · ${failed} of ${checks.length} failed`
  if (running) return `Running · ${done} of ${checks.length} done · updates automatically`
  return `Passed · ${checks.length} ${checks.length === 1 ? 'check' : 'checks'}`
}

export function PullRequestChecks({ status, requestUrl }: { status: PullRequestStatus; requestUrl: string }) {
  const checksLabel = usePreferencesStore((state) => state.checksLabel)
  const running = status.checks.some((check) => check.status === 'in_progress' || check.status === 'queued')
  const now = useNow(running)
  const isMobile = useIsMobile()
  const missing = status.permissions.missing.some((name) => name === 'checks' || name === 'statuses')
  const stages = useMemo(() => groupStages(status.checks), [status.checks])

  return <section aria-labelledby="checks-heading" className={cn('mb-10 flex flex-col gap-4', CHECKS_MIN_HEIGHT)}>
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id="checks-heading" className="text-lg font-medium">{checksNoun(checksLabel)}</h2>
      {status.checks.length > 0 && <p className="text-sm text-muted-foreground" role="status">
        {status.checksState && <span className="sr-only">{summaryMeta[status.checksState].label}: </span>}
        {summaryOf(status.checks, running)}
      </p>}
      <a href={`${requestUrl}/checks`} target="_blank" rel="noreferrer" className="ml-auto inline-flex min-h-11 items-center gap-1 rounded text-sm text-primary underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-0">View all on GitHub<ExternalLink aria-hidden="true" className="size-3.5" /></a>
    </div>
    {status.checks.length === 0
      ? <p className="text-sm text-muted-foreground">{missing ? 'No checks to show. The GitHub App is not yet allowed to read checks, so some may be missing.' : 'No checks have reported for the latest commit.'}</p>
      : isMobile ? <ChecksStacked stages={stages} now={now} /> : <ChecksPipeline stages={stages} now={now} />}
    {status.checksTruncated && <p className="text-sm text-muted-foreground">Not every check is listed. <a href={`${requestUrl}/checks`} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">See all on GitHub</a></p>}
  </section>
}

/** Left to right, one column per stage. Arrow keys move between nodes; Tab leaves the rail. */
function ChecksPipeline({ stages, now }: { stages: Stage[]; now: number }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [active, setActive] = useState<[number, number]>(() => firstAttention(stages))
  const refs = useRef(new Map<string, HTMLButtonElement>())
  const visible = (stage: Stage) => (expanded[stage.name] ? stage.checks : [...stage.checks].sort((a, b) => Number(b.status === 'failure') - Number(a.status === 'failure')).slice(0, COLLAPSED_NODES))
  const shown = stages.map(visible)
  // The remembered position can point past what is rendered now (collapsed stage, fewer checks after a refresh); keep one node tabbable.
  const stageAt = Math.max(0, Math.min(active[0], stages.length - 1))
  const rowAt = Math.max(0, Math.min(active[1], (shown[stageAt]?.length ?? 1) - 1))

  function move(stage: number, node: number) {
    const target = shown[stage]?.[Math.min(node, (shown[stage]?.length ?? 1) - 1)]
    if (!target) return
    const row = Math.min(node, shown[stage].length - 1)
    setActive([stage, row])
    refs.current.get(`${stage}:${row}`)?.focus()
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const [stage, node] = [stageAt, rowAt]
    const next: Record<string, [number, number]> = {
      ArrowRight: [Math.min(stage + 1, stages.length - 1), node], ArrowLeft: [Math.max(stage - 1, 0), node],
      ArrowDown: [stage, node + 1], ArrowUp: [stage, Math.max(node - 1, 0)],
      Home: [stage, 0], End: [stage, shown[stage].length - 1],
    }
    const to = next[event.key]
    if (!to) return
    event.preventDefault()
    move(to[0], Math.min(to[1], shown[to[0]].length - 1))
  }

  return <div role="group" aria-label="Checks in start order" onKeyDown={onKeyDown} className="-mx-1 flex snap-x snap-proximity items-start overflow-x-auto px-1 pb-2">
    {stages.map((stage, stageIndex) => {
      const hidden = stage.checks.length - shown[stageIndex].length
      return <div key={stage.name} className="flex min-w-[232px] max-w-[340px] flex-[1_1_0] snap-start items-start">
        <div role="group" aria-label={`${stage.name}, ${stage.checks.length} ${stage.checks.length === 1 ? 'check' : 'checks'}`} className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex h-6 items-center gap-2 text-sm">
            <CheckStatusIcon status={stage.status} />
            <span className="min-w-0 flex-1 truncate font-medium" title={stage.name}>{stage.name}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{stage.done === 0 && stage.status === 'queued' ? 'Queued' : `${stage.done} of ${stage.checks.length}`}</span>
          </div>
          <ul className="flex flex-col gap-2">
            {shown[stageIndex].map((check, nodeIndex) => <li key={`${check.name}-${check.checkRunId ?? nodeIndex}`}>
              <CheckNode check={check} now={now} tabIndex={stageAt === stageIndex && rowAt === nodeIndex ? 0 : -1}
                buttonRef={(element) => { if (element) refs.current.set(`${stageIndex}:${nodeIndex}`, element); else refs.current.delete(`${stageIndex}:${nodeIndex}`) }}
                onFocus={() => setActive([stageIndex, nodeIndex])} />
            </li>)}
            {(hidden > 0 || expanded[stage.name]) && stage.checks.length > COLLAPSED_NODES && <li>
              <button type="button" aria-expanded={Boolean(expanded[stage.name])} onClick={() => setExpanded((current) => ({ ...current, [stage.name]: !current[stage.name] }))}
                className="flex h-10 w-full items-center justify-center rounded-[var(--radius-control,0.5rem)] border border-dashed px-3 text-sm text-muted-foreground hover:bg-[var(--surface-hover,var(--muted))] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
                {expanded[stage.name] ? 'Show fewer' : `+${hidden} more`}
              </button>
            </li>}
          </ul>
        </div>
        {stageIndex < stages.length - 1 && <span aria-hidden="true" className="mt-8 flex w-10 shrink-0 items-center"><span className="h-px flex-1 bg-[var(--border-strong)]" /><span className="size-1.5 rounded-full bg-[var(--border-strong)]" /></span>}
      </div>
    })}
  </div>
}

function firstAttention(stages: Stage[]): [number, number] {
  const stage = stages.findIndex((item) => item.checks.some((check) => check.status === 'failure'))
  if (stage < 0) return [0, 0]
  return [stage, Math.max(0, [...stages[stage].checks].sort((a, b) => Number(b.status === 'failure') - Number(a.status === 'failure')).findIndex((check) => check.status === 'failure'))]
}

function CheckNode({ check, now, tabIndex, buttonRef, onFocus, tall }: { check: PullRequestCheck; now: number; tabIndex?: number; buttonRef?: (element: HTMLButtonElement | null) => void; onFocus?: () => void; tall?: boolean }) {
  const duration = durationOf(check, now)
  const label = statusMeta[check.status].label
  const right = duration ? `${label} · ${duration}` : label
  return <Popover>
    <PopoverTrigger render={<button type="button" ref={buttonRef} tabIndex={tabIndex} onFocus={onFocus}
      aria-label={`${check.name}, ${label}${duration ? `, ${duration}` : ''}${check.required ? ', required' : ''}`}
      className={cn('flex w-full items-center gap-2 border bg-card px-3 text-left text-sm transition-colors duration-[var(--motion-base,180ms)] hover:bg-[var(--surface-hover,var(--muted))] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
        tall ? 'min-h-12 rounded-none border-0 bg-transparent' : 'h-10 rounded-[var(--radius-control,0.5rem)]',
        check.status === 'failure' && !tall && 'border-[var(--danger-border)] bg-[var(--danger-surface)]')} />}>
      <CheckStatusIcon status={check.status} />
      <span className="min-w-0 flex-1 truncate" title={check.name}>{check.name}</span>
      {check.required && <span className="shrink-0 rounded border px-1 text-[11px] leading-4 text-muted-foreground">Required</span>}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{right}</span>
    </PopoverTrigger>
    <PopoverContent side="bottom" align="start" className="w-[min(400px,calc(100vw-2rem))] gap-3 p-4">
      <CheckDetail check={check} duration={duration} />
    </PopoverContent>
  </Popover>
}

function CheckDetail({ check, duration }: { check: PullRequestCheck; duration: string | null }) {
  const label = statusMeta[check.status].label
  const extra = check.conclusion && check.conclusion.toLowerCase().replace(/_/g, ' ') !== label.toLowerCase() ? check.conclusion.replace(/_/g, ' ') : null
  return <>
    <p className="font-medium [overflow-wrap:anywhere]">{check.name}</p>
    <p className="flex items-center gap-2 text-sm text-muted-foreground"><CheckStatusIcon status={check.status} />{[label, duration, check.required ? 'Required' : null].filter(Boolean).join(' · ')}</p>
    {(check.source || check.description) && <p className="text-sm text-muted-foreground">{[check.source, check.description].filter(Boolean).join(' · ')}</p>}
    {extra && <p className="text-sm capitalize text-muted-foreground">Result: {extra}</p>}
    {check.output.title && <p className="text-sm font-medium [overflow-wrap:anywhere]">{check.output.title}</p>}
    {check.output.summary && <p className="max-h-60 overflow-y-auto text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{check.output.summary}</p>}
    {check.url && <a href={check.url} target="_blank" rel="noreferrer" aria-label={`Open ${check.name} on GitHub`} className="inline-flex min-h-11 items-center gap-1 self-start text-sm text-primary underline-offset-4 hover:underline sm:min-h-0">Open on GitHub<ExternalLink aria-hidden="true" className="size-3.5" /></a>}
  </>
}

/** Phone: a strip that shows the whole run at a glance, then one group per stage. */
function ChecksStacked({ stages, now }: { stages: Stage[]; now: number }) {
  const label = stages.map((stage) => {
    const counts = severity.map((key) => [stage.checks.filter((check) => check.status === key).length, statusMeta[key].label.toLowerCase()] as const).filter(([count]) => count)
    return `${stage.name}: ${counts.map(([count, name]) => `${count} ${name}`).join(', ')}.`
  }).join(' ')
  return <div className="flex flex-col gap-3">
    <div role="img" aria-label={label} className="flex h-2 w-full gap-1.5">
      {stages.map((stage) => <span key={stage.name} className="flex gap-0.5" style={{ flexGrow: stage.checks.length, flexBasis: 0 }}>
        {stage.checks.map((check, index) => <span key={index} className={cn('flex-1 rounded-sm', statusMeta[check.status].bar)} />)}
      </span>)}
    </div>
    <div className="divide-y divide-[var(--border-subtle)]">
      {stages.map((stage) => <StageGroup key={stage.name} stage={stage} now={now} />)}
    </div>
  </div>
}

function StageGroup({ stage, now }: { stage: Stage; now: number }) {
  const [open, setOpen] = useState(() => stage.checks.some((check) => check.status === 'failure' || check.status === 'in_progress'))
  const id = `checks-stage-${stage.name.replace(/\W+/g, '-')}`
  return <div>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-center gap-2 text-left text-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
      <CheckStatusIcon status={stage.status} />
      <span className="min-w-0 flex-1 truncate font-medium">{stage.name}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{stage.done} of {stage.checks.length}</span>
      <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
    </button>
    {open && <ul id={id}>{stage.checks.map((check, index) => <li key={`${check.name}-${index}`}><CheckNode check={check} now={now} tall /></li>)}</ul>}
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
