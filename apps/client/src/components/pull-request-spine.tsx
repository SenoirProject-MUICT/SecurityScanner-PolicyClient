import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('reviews')
  const [open, setOpen] = useState(false)
  const steps = buildLifecycle(request, status)
  const summary = (id: StepId) => isLoading ? t('pullRequests.spine.loading') : !status ? t('pullRequests.spine.unavailable') : steps.find((step) => step.id === id)!.summary
  const done = t('pullRequests.spine.stepsDone', { done: steps.filter((step) => step.status === 'success').length, total: steps.length })
  const state = status?.state ?? request.state
  const conflicting = status?.mergeable === 'conflicting'
  const mergeFact = isLoading ? t('pullRequests.spine.loading')
    : state === 'merged' ? t('pullRequests.spine.merged')
      : state === 'closed' ? t('pullRequests.spine.closed')
        : !status ? t('pullRequests.spine.unavailable')
          : conflicting ? t('pullRequests.spine.hasConflicts') : status.mergeable === 'mergeable' ? t('pullRequests.spine.noConflicts') : t('pullRequests.spine.checkingConflicts')
  const draft = state === 'open' && (status?.isDraft ?? request.isDraft)

  const fact = (label: string, value: ReactNode) => <li className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 border-b border-[var(--border-subtle)] py-2.5 text-sm">
    <span className="text-muted-foreground">{label}</span>
    <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">{value}</div>
  </li>
  const facts = <ul aria-label={t('pullRequests.spine.progress')}>
    {fact(t('pullRequests.spine.facts.checks'), <><span>{summary('checks')}</span>{status && <button type="button" onClick={onOpenPipeline} className={cn(link, 'text-left')}>{t('pullRequests.spine.seeInPipeline')}</button>}</>)}
    {fact(t('pullRequests.spine.facts.review'), <span>{summary('review')}</span>)}
    {fact(t('pullRequests.spine.facts.merge'), <span><span className={cn(conflicting && state === 'open' && 'text-[var(--danger-text)]')}>{mergeFact}</span>{draft && ` · ${t('pullRequests.draft')}`}</span>)}
    {fact(t('pullRequests.spine.facts.opened'), <>
      <span>{request.author.login} · {formatRelative(request.createdAt)}</span>
      <span className="font-mono text-xs"><span title={request.sourceBranch}>{request.sourceBranch}</span> <span aria-label={t('pullRequests.spine.into')}>→</span> <span title={request.targetBranch}>{request.targetBranch}</span></span>
      <a href={request.url} target="_blank" rel="noreferrer" className={link}>{t('pullRequests.openOnGithub')}</a>
    </>)}
  </ul>

  if (wide) return <aside aria-label={t('pullRequests.spine.lifecycle')} className="sticky top-4 flex flex-col self-start">
    {merge}
    <div className="mt-5 border-t border-[var(--border-subtle)]">{facts}</div>
    <p className="mt-2.5 text-xs text-muted-foreground">{done}</p>
  </aside>

  return <div className="mb-6">
    {merge}
    <button type="button" aria-expanded={open} aria-controls="pull-request-steps" onClick={() => setOpen((value) => !value)} className="mt-4 flex min-h-11 w-full items-center justify-between gap-3 border-y border-[var(--border-subtle)] text-left text-sm">
      <span>{t('pullRequests.spine.details')} <span className="text-muted-foreground">· {done}</span></span>
      <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
    </button>
    <div id="pull-request-steps" hidden={!open}>{open && facts}</div>
  </div>
}
