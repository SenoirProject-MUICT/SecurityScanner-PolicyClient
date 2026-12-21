import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { CheckStatusIcon } from '@/components/pull-request-checks'
import { formatRelative } from '@/libs/repositories/format'
import { buildLifecycle, nextStep } from '@/libs/repositories/lifecycle'
import { cn } from '@/libs/utils'
import type { PullRequestStatus, ReviewRequest } from '@/libs/repositories'

const branchChip = 'inline-block max-w-full truncate rounded-[var(--radius-item,6px)] border bg-[var(--surface-subtle)] px-1.5 py-0.5 align-middle font-mono text-xs'

type Props = {
  request: ReviewRequest
  status: PullRequestStatus | null
  isLoading: boolean
  /** The wide layout shows the steps all the time and puts the merge actions in the last step. */
  wide: boolean
  onOpenPipeline: () => void
  /** The merge actions, shown inside the Merge step on a wide screen. */
  merge: ReactNode
}

/** The pull request's life from the left: each step says what is holding it. */
export function PullRequestSpine({ request, status, isLoading, wide, onOpenPipeline, merge }: Props) {
  const [open, setOpen] = useState(false)
  const steps = buildLifecycle(request, status)
  const { line, terminal, done, total } = nextStep(steps)

  const list = <ol aria-label="Pull request progress" className="flex flex-col">
    {steps.map((step, index) => <li key={step.id} className="relative flex gap-3 pb-5 last:pb-0">
      {index < steps.length - 1 && <span aria-hidden="true" className="absolute top-6 bottom-0 left-2 w-px bg-[var(--border-subtle)]" />}
      <CheckStatusIcon status={step.status} className="relative mt-0.5 size-4 bg-background" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">{step.label}</span>
        {step.id === 'opened'
          ? <span className="flex min-w-0 flex-col gap-1 text-[length:var(--type-sm)] text-muted-foreground">
              <span><span className="text-foreground">{request.author.login}</span> · {formatRelative(request.createdAt)}</span>
              <span className="flex min-w-0 items-center gap-1.5"><span className={cn(branchChip, 'max-w-[45%]')} title={request.sourceBranch}>{request.sourceBranch}</span><span aria-label="into">→</span><span className={cn(branchChip, 'max-w-[45%]')} title={request.targetBranch}>{request.targetBranch}</span></span>
              <a href={request.url} target="_blank" rel="noreferrer" className="w-fit text-foreground underline underline-offset-2">Open on GitHub</a>
            </span>
          : <span className={cn('text-[length:var(--type-sm)] [overflow-wrap:anywhere]', step.holding && step.id !== 'merge' ? 'text-foreground' : 'text-muted-foreground')}>{isLoading ? 'Loading…' : step.summary}</span>}
        {step.id === 'checks' && status && <button type="button" onClick={onOpenPipeline} className="w-fit text-[length:var(--type-sm)] underline underline-offset-2 hover:text-foreground">See in Pipeline</button>}
        {step.id === 'merge' && wide && merge}
      </div>
    </li>)}
  </ol>

  if (wide) return <aside aria-label="Lifecycle" className="sticky top-4 self-start">{list}</aside>

  return <div className="mb-6">
    <button type="button" aria-expanded={open} aria-controls="pull-request-steps" onClick={() => setOpen((value) => !value)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-control)] border px-3 py-2 text-left">
      <span className="flex min-w-0 flex-col"><span className="font-medium [overflow-wrap:anywhere]">{terminal ? line : `Next: ${line}`}</span><span className="text-xs text-muted-foreground">{done} of {total} steps done</span></span>
      <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
    </button>
    <div id="pull-request-steps" className="px-3 pt-4" hidden={!open}>{open && list}</div>
    {merge}
  </div>
}
