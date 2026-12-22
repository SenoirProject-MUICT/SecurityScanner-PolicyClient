import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { formatRelative } from '@/libs/repositories/format'
import { buildLifecycle, type StepId } from '@/libs/repositories/lifecycle'
import { cn } from '@/libs/utils'
import type { PullRequestStatus, ReviewRequest } from '@/libs/repositories'

const link = 'w-fit underline underline-offset-4 decoration-[var(--border-strong)] hover:decoration-current'

type Props = {
  request: ReviewRequest
  status: PullRequestStatus | null
  isLoading: boolean
  /** The wide layout keeps the facts open beside the tabs; narrow screens fold them under "Details". */
  wide: boolean
  onOpenPipeline: () => void
  /** The verdict and merge actions (or their skeleton or error). */
  merge: ReactNode
}

/** The pull request's status: the verdict and its action first, then the facts behind it. */
export function PullRequestSpine({ request, status, isLoading, wide, onOpenPipeline, merge }: Props) {
  const [open, setOpen] = useState(false)
  const steps = buildLifecycle(request, status)
  const summary = (id: StepId) => isLoading ? 'Loading…' : !status ? 'Unavailable' : steps.find((step) => step.id === id)!.summary
  const done = `${steps.filter((step) => step.status === 'success').length} of ${steps.length} steps done`
  const state = status?.state ?? request.state
  const conflicting = status?.mergeable === 'conflicting'
  const mergeFact = isLoading ? 'Loading…'
    : state === 'merged' ? 'Merged'
      : state === 'closed' ? 'Closed without merging'
        : !status ? 'Unavailable'
          : conflicting ? 'Has conflicts' : status.mergeable === 'mergeable' ? 'No conflicts' : 'Checking for conflicts…'
  const draft = state === 'open' && (status?.isDraft ?? request.isDraft)

  const fact = (label: string, value: ReactNode) => <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 border-b border-[var(--border-subtle)] py-2.5 text-sm">
    <span className="text-muted-foreground">{label}</span>
    <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">{value}</div>
  </li>
  const facts = <ul aria-label="Pull request progress">
    {fact('Checks', <><span>{summary('checks')}</span>{status && <button type="button" onClick={onOpenPipeline} className={cn(link, 'text-left')}>See in Pipeline</button>}</>)}
    {fact('Review', <span>{summary('review')}</span>)}
    {fact('Merge', <span><span className={cn(conflicting && state === 'open' && 'text-[var(--danger-text)]')}>{mergeFact}</span>{draft && ' · Draft'}</span>)}
    {fact('Opened', <>
      <span>{request.author.login} · {formatRelative(request.createdAt)}</span>
      <span className="font-mono text-xs"><span title={request.sourceBranch}>{request.sourceBranch}</span> <span aria-label="into">→</span> <span title={request.targetBranch}>{request.targetBranch}</span></span>
      <a href={request.url} target="_blank" rel="noreferrer" className={link}>Open on GitHub</a>
    </>)}
  </ul>

  if (wide) return <aside aria-label="Lifecycle" className="sticky top-4 flex flex-col self-start">
    {merge}
    <div className="mt-5 border-t border-[var(--border-subtle)]">{facts}</div>
    <p className="mt-2.5 text-xs text-muted-foreground">{done}</p>
  </aside>

  return <div className="mb-6">
    {merge}
    <button type="button" aria-expanded={open} aria-controls="pull-request-steps" onClick={() => setOpen((value) => !value)} className="mt-4 flex min-h-11 w-full items-center justify-between gap-3 border-y border-[var(--border-subtle)] text-left text-sm">
      <span>Details <span className="text-muted-foreground">· {done}</span></span>
      <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
    </button>
    <div id="pull-request-steps" hidden={!open}>{open && facts}</div>
  </div>
}
