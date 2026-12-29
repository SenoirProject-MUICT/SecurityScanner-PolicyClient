import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleMinus, CircleSlash, CircleX, Clock, ExternalLink, LoaderCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { compareNames } from '@/libs/format'
import { cn } from '@/libs/utils'
import { formatDuration } from '@/libs/repositories/format'
import { CHECKS_MIN_HEIGHT } from '@/libs/repositories/layout'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { CheckStatus, ChecksState, PullRequestCheck, PullRequestStatus } from '@/libs/repositories'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'

const STATUS_KEYS = {
  failure: 'pullRequests.checks.status.failure',
  in_progress: 'pullRequests.checks.status.in_progress',
  queued: 'pullRequests.checks.status.queued',
  cancelled: 'pullRequests.checks.status.cancelled',
  success: 'pullRequests.checks.status.success',
  neutral: 'pullRequests.checks.status.neutral',
  skipped: 'pullRequests.checks.status.skipped',
} as const

const statusMeta: Record<CheckStatus, { icon: typeof CircleCheck; tone: string; bar: string }> = {
  failure: { icon: CircleX, tone: 'text-[var(--danger-text)]', bar: 'bg-[var(--danger-text)]' },
  in_progress: { icon: LoaderCircle, tone: 'text-[var(--info-text)]', bar: 'bg-[var(--info-text)]' },
  queued: { icon: Clock, tone: 'text-[var(--info-text)]', bar: 'bg-[var(--info-text)]' },
  cancelled: { icon: CircleSlash, tone: 'text-muted-foreground', bar: 'bg-[var(--border-strong)]' },
  success: { icon: CircleCheck, tone: 'text-[var(--success-text)]', bar: 'bg-[var(--success-text)]' },
  neutral: { icon: CircleMinus, tone: 'text-muted-foreground', bar: 'bg-[var(--border-strong)]' },
  skipped: { icon: CircleDashed, tone: 'text-muted-foreground', bar: 'bg-[var(--border-strong)]' },
}
const statusBadgeTone: Record<CheckStatus, string> = {
  failure: 'border-[var(--danger-border)] bg-[var(--danger-surface)]',
  in_progress: 'border-[var(--info-border)] bg-[var(--info-surface)]',
  queued: 'border-[var(--info-border)] bg-[var(--info-surface)]',
  cancelled: 'border-[var(--border-strong)] bg-muted/60',
  success: 'border-[var(--success-border)] bg-[var(--success-surface)]',
  neutral: 'border-border bg-muted/50',
  skipped: 'border-border bg-muted/50',
}

// Geometry constants shared by the pill stack and SVG branching connectors so lines hit pill centers exactly.
const NODE_HEIGHT = 44
const NODE_GAP = 10
const NODE_PITCH = NODE_HEIGHT + NODE_GAP
const Y0 = NODE_HEIGHT / 2
const CONNECTOR_WIDTH = 56
const CONNECTOR_RADIUS = 10
const LEFT_RAIL_X = 16
const RIGHT_RAIL_X = 40

// Worst first: it decides the status shown for a whole stage.
const severity: CheckStatus[] = ['failure', 'cancelled', 'in_progress', 'queued', 'success', 'neutral', 'skipped']
const COLLAPSED_NODES = 5

const SUMMARY_KEYS = {
  failure: 'pullRequests.checks.summary.failure',
  pending: 'pullRequests.checks.summary.pending',
  success: 'pullRequests.checks.summary.success',
} as const
const summaryStatus: Record<ChecksState, CheckStatus> = { failure: 'failure', pending: 'in_progress', success: 'success' }

export function CheckStatusIcon({ status, className }: { status: CheckStatus; className?: string }) {
  const { icon: Icon, tone } = statusMeta[status]
  return <Icon aria-hidden="true" data-check-status={status} className={cn('size-4 shrink-0', tone, status === 'in_progress' && 'animate-spin motion-reduce:animate-none', className)} />
}

export function ChecksBadge({ state }: { state: ChecksState }) {
  const { t } = useTranslation('reviews')
  return <span className="flex items-center gap-1"><CheckStatusIcon status={summaryStatus[state]} className="size-3.5" />{t(SUMMARY_KEYS[state])}</span>
}

/** Extra actions for one check's detail, for callers that know more about it (its job log and run). */
const CheckActions = createContext<((check: PullRequestCheck) => ReactNode) | undefined>(undefined)

type Stage = { name: string; checks: PullRequestCheck[]; status: CheckStatus; done: number }

/** Stages are the checks of one workflow or app, in the order they started. This is start order, not a dependency graph. */
function groupStages(checks: PullRequestCheck[], other: string): Stage[] {
  const started = (check: PullRequestCheck) => (check.startedAt ? Date.parse(check.startedAt) : Number.POSITIVE_INFINITY)
  const bySource = new Map<string, PullRequestCheck[]>()
  for (const check of checks) bySource.set(check.source || other, [...(bySource.get(check.source || other) ?? []), check])
  return [...bySource.entries()]
    .map(([name, members]) => {
      const sorted = [...members].sort((a, b) => started(a) - started(b) || compareNames(a.name, b.name))
      const status = severity.find((key) => sorted.some((check) => check.status === key)) ?? 'neutral'
      return { name, checks: sorted, status, done: sorted.filter((check) => check.status !== 'queued' && check.status !== 'in_progress').length }
    })
    .sort((a, b) => started(a.checks[0]) - started(b.checks[0]) || compareNames(a.name, b.name))
}

function durationOf(check: PullRequestCheck, now: number) {
  const end = check.completedAt ? Date.parse(check.completedAt) : check.status === 'in_progress' ? now : null
  return check.startedAt && end && check.status !== 'skipped' ? formatDuration(end - Date.parse(check.startedAt)) : null
}

function summaryOf(checks: PullRequestCheck[], running: boolean, t: TFunction<'reviews'>) {
  const failed = checks.filter((check) => check.status === 'failure').length
  const done = checks.filter((check) => check.status !== 'queued' && check.status !== 'in_progress').length
  if (failed) return t('pullRequests.checks.failedSummary', { failed, total: checks.length })
  if (running) return t('pullRequests.checks.runningSummary', { done, total: checks.length })
  return t(checks.length === 1 ? 'pullRequests.checks.passedSummaryOne' : 'pullRequests.checks.passedSummaryOther', { count: checks.length })
}

export function PullRequestChecks({ status, requestUrl, checkActions }: { status: PullRequestStatus; requestUrl: string; checkActions?: (check: PullRequestCheck) => ReactNode }) {
  const { t } = useTranslation('reviews')
  const checksLabel = usePreferencesStore((state) => state.checksLabel)
  const running = status.checks.some((check) => check.status === 'in_progress' || check.status === 'queued')
  const now = useNow(running)
  const isMobile = useIsMobile()
  const missing = status.permissions.missing.some((name) => name === 'checks' || name === 'statuses')
  const stages = useMemo(() => groupStages(status.checks, t('pullRequests.checks.otherSource')), [status.checks, t])

  return <section aria-labelledby="checks-heading" className={cn('mb-10 flex flex-col gap-4', CHECKS_MIN_HEIGHT)}>
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id="checks-heading" className="text-lg font-medium">{checksNoun(checksLabel)}</h2>
      {status.checks.length > 0 && <p className="text-sm text-muted-foreground" role="status">
        {status.checksState && <span className="sr-only">{t(SUMMARY_KEYS[status.checksState])}: </span>}
        {summaryOf(status.checks, running, t)}
      </p>}
      <a href={`${requestUrl}/checks`} target="_blank" rel="noreferrer" className="ml-auto inline-flex min-h-11 items-center gap-1 rounded text-sm text-primary underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-0">{t('pullRequests.checks.viewAllGithub')}<ExternalLink aria-hidden="true" className="size-3.5" /></a>
    </div>
    {status.checks.length === 0
      ? <p className="text-sm text-muted-foreground">{missing ? t('pullRequests.checks.noChecksMissing') : t('pullRequests.checks.noChecks')}</p>
      : <CheckActions.Provider value={checkActions}>{isMobile ? <ChecksStacked stages={stages} now={now} /> : <ChecksPipeline stages={stages} now={now} />}</CheckActions.Provider>}
    {status.checksTruncated && <p className="text-sm text-muted-foreground">{t('pullRequests.checks.truncated')} <a href={`${requestUrl}/checks`} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">{t('pullRequests.checks.seeAllGithub')}</a></p>}
  </section>
}

/** Left to right, one column per stage. Arrow keys move between nodes; Tab leaves the rail. */
function ChecksPipeline({ stages, now }: { stages: Stage[]; now: number }) {
  const { t } = useTranslation('reviews')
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

  return <div role="group" aria-label={t('pullRequests.checks.startOrder')} onKeyDown={onKeyDown} className="overflow-x-auto rounded-[var(--radius-surface,0.75rem)] border bg-[var(--surface-subtle)]/60 p-5">
    <div className="flex w-full snap-x snap-proximity items-start">
      {stages.map((stage, stageIndex) => {
        const hidden = stage.checks.length - shown[stageIndex].length
        return <Fragment key={stage.name}>
          <div role="group" aria-label={t(stage.checks.length === 1 ? 'pullRequests.checks.stageLabelOne' : 'pullRequests.checks.stageLabelOther', { name: stage.name, count: stage.checks.length })} className="flex min-w-[196px] flex-1 basis-0 snap-start flex-col">
            <div className="mb-3 flex h-6 items-center gap-2 px-1 text-sm">
              <span className="min-w-0 flex-1 truncate font-semibold tracking-tight text-foreground" title={stage.name}>{stage.name}</span>
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">{stage.done === 0 && stage.status === 'queued' ? t('pullRequests.checks.status.queued') : `${stage.done}/${stage.checks.length}`}</span>
            </div>
            <ul className="flex flex-col gap-2.5">
              {shown[stageIndex].map((check, nodeIndex) => <li key={`${check.name}-${check.checkRunId ?? nodeIndex}`}>
                <CheckNode check={check} now={now} tabIndex={stageAt === stageIndex && rowAt === nodeIndex ? 0 : -1}
                  buttonRef={(element) => { if (element) refs.current.set(`${stageIndex}:${nodeIndex}`, element); else refs.current.delete(`${stageIndex}:${nodeIndex}`) }}
                  onFocus={() => setActive([stageIndex, nodeIndex])} />
              </li>)}
              {(hidden > 0 || expanded[stage.name]) && stage.checks.length > COLLAPSED_NODES && <li>
                <button type="button" aria-expanded={Boolean(expanded[stage.name])} onClick={() => setExpanded((current) => ({ ...current, [stage.name]: !current[stage.name] }))}
                  className="flex h-11 w-full cursor-pointer items-center justify-center rounded-full border border-dashed bg-card/50 px-4 text-sm text-muted-foreground transition-colors hover:bg-[var(--surface-hover,var(--muted))] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none motion-reduce:transition-none">
                  {expanded[stage.name] ? t('pullRequests.checks.showFewer') : t('pullRequests.checks.moreHidden', { count: hidden })}
                </button>
              </li>}
            </ul>
          </div>
          {stageIndex < stages.length - 1 && <StageConnector leftCount={shown[stageIndex].length} rightCount={shown[stageIndex + 1].length} />}
        </Fragment>
      })}
    </div>
  </div>
}

/** Smooth rounded SVG fan-in / fan-out connectors linking adjacent stage pill stacks. */
function StageConnector({ leftCount, rightCount }: { leftCount: number; rightCount: number }) {
  const height = Math.max(leftCount, rightCount, 1) * NODE_PITCH - NODE_GAP
  const leftPaths = Array.from({ length: Math.max(leftCount - 1, 0) }, (_, index) => {
    const y = (index + 1) * NODE_PITCH + Y0
    return `M 0 ${y} H ${LEFT_RAIL_X - CONNECTOR_RADIUS} Q ${LEFT_RAIL_X} ${y} ${LEFT_RAIL_X} ${y - CONNECTOR_RADIUS} V ${Y0 + CONNECTOR_RADIUS} Q ${LEFT_RAIL_X} ${Y0} ${LEFT_RAIL_X + CONNECTOR_RADIUS} ${Y0}`
  })
  const rightPaths = Array.from({ length: Math.max(rightCount - 1, 0) }, (_, index) => {
    const y = (index + 1) * NODE_PITCH + Y0
    return `M ${RIGHT_RAIL_X - CONNECTOR_RADIUS} ${Y0} Q ${RIGHT_RAIL_X} ${Y0} ${RIGHT_RAIL_X} ${Y0 + CONNECTOR_RADIUS} V ${y - CONNECTOR_RADIUS} Q ${RIGHT_RAIL_X} ${y} ${RIGHT_RAIL_X + CONNECTOR_RADIUS} ${y} H ${CONNECTOR_WIDTH}`
  })
  return <svg
    aria-hidden="true"
    width={CONNECTOR_WIDTH}
    height={height}
    viewBox={`0 0 ${CONNECTOR_WIDTH} ${height}`}
    className="mt-9 shrink-0 overflow-visible"
  >
    <g stroke="var(--border-strong)" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={`M 0 ${Y0} H ${CONNECTOR_WIDTH}`} />
      {leftPaths.map((d, index) => <path key={`l-${index}`} d={d} />)}
      {rightPaths.map((d, index) => <path key={`r-${index}`} d={d} />)}
    </g>
  </svg>
}

function firstAttention(stages: Stage[]): [number, number] {
  const stage = stages.findIndex((item) => item.checks.some((check) => check.status === 'failure'))
  if (stage < 0) return [0, 0]
  return [stage, Math.max(0, [...stages[stage].checks].sort((a, b) => Number(b.status === 'failure') - Number(a.status === 'failure')).findIndex((check) => check.status === 'failure'))]
}

function CheckNode({ check, now, tabIndex, buttonRef, onFocus, tall }: { check: PullRequestCheck; now: number; tabIndex?: number; buttonRef?: (element: HTMLButtonElement | null) => void; onFocus?: () => void; tall?: boolean }) {
  const { t } = useTranslation('reviews')
  const duration = durationOf(check, now)
  const label = t(STATUS_KEYS[check.status])
  const right = duration ? t('pullRequests.checks.duration', { status: label, duration }) : label
  const spoken = t('pullRequests.checks.ariaLabel', {
    name: check.name,
    status: label,
    duration: duration ? t('pullRequests.checks.durationPart', { duration }) : '',
    required: check.required ? t('pullRequests.checks.requiredPart') : '',
  })
  if (tall) {
    return <Popover>
      <PopoverTrigger render={<button type="button" ref={buttonRef} tabIndex={tabIndex} onFocus={onFocus}
        aria-label={spoken}
        className="flex min-h-12 w-full items-center gap-2 rounded-none border-0 bg-transparent px-3 text-left text-sm transition-colors duration-[var(--motion-base,180ms)] hover:bg-[var(--surface-hover,var(--muted))] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none motion-reduce:transition-none" />}>
        <CheckStatusIcon status={check.status} />
        <span className="min-w-0 flex-1 truncate" title={check.name}>{check.name}</span>
        {check.required && <span className="shrink-0 rounded border px-1 text-[11px] leading-4 text-muted-foreground">{t('pullRequests.checks.required')}</span>}
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{right}</span>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" className="w-[min(400px,calc(100vw-2rem))] gap-3 p-4">
        <CheckDetail check={check} duration={duration} />
      </PopoverContent>
    </Popover>
  }
  return <Popover>
    <PopoverTrigger render={<button type="button" ref={buttonRef} tabIndex={tabIndex} onFocus={onFocus}
      aria-label={spoken}
      className={cn('group/node flex h-11 w-full cursor-pointer items-center gap-2.5 rounded-full border bg-card pl-2 pr-2.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-[background-color,border-color,box-shadow] duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover,var(--muted))] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none motion-reduce:transition-none',
        check.status === 'failure' && 'border-[var(--danger-border)] bg-[var(--danger-surface)]')} />}>
      <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full border', statusBadgeTone[check.status])}>
        <CheckStatusIcon status={check.status} className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-medium leading-tight text-foreground" title={check.name}>{check.name}</span>
          {check.required && <span className="shrink-0 rounded-full border px-1.5 text-[10px] font-medium leading-4 text-muted-foreground">{t('pullRequests.checks.required')}</span>}
        </span>
        <span className="truncate text-[11px] leading-tight text-muted-foreground tabular-nums">{right}</span>
      </span>
      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-background/80 text-muted-foreground transition-colors group-hover/node:border-[var(--border-strong)] group-hover/node:text-foreground">
        <ChevronRight className="size-3.5" />
      </span>
    </PopoverTrigger>
    <PopoverContent side="bottom" align="start" className="w-[min(400px,calc(100vw-2rem))] gap-3 p-4">
      <CheckDetail check={check} duration={duration} />
    </PopoverContent>
  </Popover>
}

function CheckDetail({ check, duration }: { check: PullRequestCheck; duration: string | null }) {
  const { t } = useTranslation('reviews')
  const actions = useContext(CheckActions)
  const label = t(STATUS_KEYS[check.status])
  const extra = check.conclusion && check.conclusion.toLowerCase().replace(/_/g, ' ') !== label.toLowerCase() ? check.conclusion.replace(/_/g, ' ') : null
  return <>
    <p className="font-medium [overflow-wrap:anywhere]">{check.name}</p>
    <p className="flex items-center gap-2 text-sm text-muted-foreground"><CheckStatusIcon status={check.status} />{[label, duration, check.required ? t('pullRequests.checks.required') : null].filter(Boolean).join(' · ')}</p>
    {(check.source || check.description) && <p className="text-sm text-muted-foreground">{[check.source, check.description].filter(Boolean).join(' · ')}</p>}
    {extra && <p className="text-sm capitalize text-muted-foreground">{t('pullRequests.checks.result', { result: extra })}</p>}
    {check.output.title && <p className="text-sm font-medium [overflow-wrap:anywhere]">{check.output.title}</p>}
    {check.output.summary && <p className="max-h-60 overflow-y-auto text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{check.output.summary}</p>}
    {check.url && <a href={check.url} target="_blank" rel="noreferrer" aria-label={t('pullRequests.checks.openOnGithubFor', { name: check.name })} className="inline-flex min-h-11 items-center gap-1 self-start text-sm text-primary underline-offset-4 hover:underline sm:min-h-0">{t('pullRequests.checks.openOnGithub')}<ExternalLink aria-hidden="true" className="size-3.5" /></a>}
    {actions?.(check)}
  </>
}

/** Phone: a strip that shows the whole run at a glance, then one group per stage. */
function ChecksStacked({ stages, now }: { stages: Stage[]; now: number }) {
  const { t } = useTranslation('reviews')
  const label = stages.map((stage) => {
    const counts = severity.map((key) => [stage.checks.filter((check) => check.status === key).length, t(STATUS_KEYS[key]).toLowerCase()] as const).filter(([count]) => count)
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
  const { t } = useTranslation('reviews')
  const [open, setOpen] = useState(() => stage.checks.some((check) => check.status === 'failure' || check.status === 'in_progress'))
  const id = `checks-stage-${stage.name.replace(/\W+/g, '-')}`
  return <div>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-center gap-2 text-left text-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
      <CheckStatusIcon status={stage.status} />
      <span className="min-w-0 flex-1 truncate font-medium">{stage.name}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{t('pullRequests.checks.stageDone', { done: stage.done, total: stage.checks.length })}</span>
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
