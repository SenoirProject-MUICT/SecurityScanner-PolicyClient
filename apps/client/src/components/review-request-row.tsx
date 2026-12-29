import { useTranslation } from 'react-i18next'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { useRepositoryVerdict, verdictLabels } from '@/libs/repositories/scanner'
import { Link } from 'react-router'
import { ChevronRight, CircleCheck, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, LoaderCircle } from 'lucide-react'
import { formatRelative } from '@/libs/repositories/format'
import { cn } from '@/libs/utils'
import type { ChecksState, ReviewRequest } from '@/libs/repositories'

export const requestColumns = 'grid grid-cols-[16px_minmax(0,1fr)] gap-x-3 md:grid-cols-[16px_minmax(0,1fr)_148px_136px_112px_16px] md:gap-x-4'

function stateOf(request: ReviewRequest) {
  if (request.state === 'merged') return { label: 'pullRequestList.state.merged', Icon: GitMerge, tone: 'text-[var(--label-violet-text)]' }
  if (request.state === 'closed') return { label: 'pullRequestList.state.closed', Icon: GitPullRequestClosed, tone: 'text-[var(--danger-text)]' }
  if (request.isDraft) return { label: 'pullRequestList.state.draft', Icon: GitPullRequestDraft, tone: 'text-muted-foreground' }
  return { label: 'pullRequestList.state.open', Icon: GitPullRequest, tone: 'text-[var(--success-text)]' }
}

const CHECKS: Record<ChecksState, { long: 'pullRequestList.checks.failed' | 'pullRequestList.checks.running' | 'pullRequestList.checks.passed'; short: 'pullRequestList.checks.failedShort' | 'pullRequestList.checks.runningShort' | 'pullRequestList.checks.passedShort'; Icon: typeof CircleX; tone: string }> = {
  failure: { long: 'pullRequestList.checks.failed', short: 'pullRequestList.checks.failedShort', Icon: CircleX, tone: 'border-[var(--danger-border)] bg-[var(--danger-surface)] text-[var(--danger-text)]' },
  pending: { long: 'pullRequestList.checks.running', short: 'pullRequestList.checks.runningShort', Icon: LoaderCircle, tone: 'border-[var(--info-border)] bg-[var(--info-surface)] text-[var(--info-text)]' },
  success: { long: 'pullRequestList.checks.passed', short: 'pullRequestList.checks.passedShort', Icon: CircleCheck, tone: 'border-[var(--success-border)] bg-[var(--success-surface)] text-[var(--success-text)]' },
}

function ChecksChip({ state, short }: { state: ChecksState; short?: boolean }) {
  const { t } = useTranslation('reviews')
  const { long, short: shortKey, Icon, tone } = CHECKS[state]
  return <span className={cn('inline-flex items-center gap-1 rounded-[var(--radius-item)] border px-2 py-0.5 text-xs whitespace-nowrap', tone)}><Icon className={cn('size-3', state === 'pending' && 'motion-safe:animate-spin')} />{short ? t(shortKey) : t(long)}</span>
}

function Changes({ request }: { request: ReviewRequest }) {
  const { t } = useTranslation('reviews')
  const { total, additions, deletions } = request.fileSummary
  return <span className="font-mono text-xs tabular-nums whitespace-nowrap"><span className="font-sans text-muted-foreground">{t(total === 1 ? 'pullRequestList.changes.fileOne' : 'pullRequestList.changes.fileOther', { count: total })} </span><span className="text-[var(--success-text)]">+{additions}</span> <span className="text-[var(--danger-text)]">−{deletions}</span></span>
}

type RowProps = { request: ReviewRequest; to: string; defaultBranch: string }

export function ReviewRequestRow({ request, to, defaultBranch }: RowProps) {
  const { t } = useTranslation('reviews')
  const verdict = useRepositoryVerdict(request)
  const { label: labelKey, Icon, tone } = stateOf(request)
  const label = t(labelKey as 'pullRequestList.state.open')
  const { total, additions, deletions } = request.fileSummary
  const showChecks = request.state === 'open' && request.checksState
  const target = request.targetBranch !== defaultBranch ? ` → ${request.targetBranch}` : ''
  const spoken = [
    request.title,
    t('pullRequestList.aria.numberBy', { number: request.number, author: request.author.login }),
    t('pullRequestList.aria.fromBranch', { branch: request.sourceBranch }),
    label,
    verdict && verdictLabels[verdict],
    showChecks && t(CHECKS[request.checksState!].long).toLowerCase(),
    t('pullRequestList.aria.changes', { files: t(total === 1 ? 'pullRequestList.changes.fileOne' : 'pullRequestList.changes.fileOther', { count: total }), additions, deletions }),
    t('pullRequestList.aria.updated', { when: formatRelative(request.updatedAt) }),
  ].filter(Boolean).join(', ')

  return <Link to={to} aria-label={spoken} className={cn(requestColumns, 'items-start rounded-[var(--radius-item)] px-3 py-3 transition-colors duration-[var(--motion-fast)] hover:bg-[var(--surface-hover)] active:bg-[var(--surface-selected)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] max-sm:min-h-18 max-sm:px-1 md:min-h-16 md:items-center')}>
    <Icon aria-hidden="true" className={cn('mt-0.5 size-4 md:mt-0', tone)} />
    <span aria-hidden="true" className="flex min-w-0 flex-col gap-1">
      <span className="flex items-center gap-2">
        <span title={request.title} className="line-clamp-2 font-medium md:line-clamp-1">{request.title}</span>
        {request.isDraft && request.state === 'open' && <span className="shrink-0 rounded-[var(--radius-item)] border border-[var(--border-default)] px-1.5 text-xs leading-5 text-muted-foreground">{t('pullRequests.draft')}</span>}
      </span>
      <span className="truncate text-xs text-muted-foreground">#{request.number} · {request.author.login} · <span className="font-mono">{request.sourceBranch}{target}</span><span className="md:hidden"> · {formatRelative(request.updatedAt)}</span></span>
      {verdict && <span className="text-xs"><ScannerVerdict verdict={verdict} /></span>}
      <span className="mt-1 flex flex-wrap items-center gap-2 md:hidden">{showChecks && <ChecksChip state={request.checksState!} short />}<Changes request={request} /></span>
    </span>
    <span aria-hidden="true" className="max-md:hidden">{showChecks ? <ChecksChip state={request.checksState!} /> : <span className="text-muted-foreground">—</span>}</span>
    <span aria-hidden="true" className="max-md:hidden"><Changes request={request} /></span>
    <span aria-hidden="true" className="text-[length:var(--type-sm)] text-muted-foreground max-md:hidden">{formatRelative(request.updatedAt)}</span>
    <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground max-md:hidden" />
  </Link>
}
