import { useTranslation } from 'react-i18next'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { useRepositoryVerdict } from '@/libs/repositories/scanner'
import { Link } from 'react-router'
import { formatRelative } from '@/libs/repositories/format'
import { repositoryName } from '@/libs/repositories/pull-request-groups'
import { CheckStatusIcon } from '@/components/pull-request-checks'
import { cn } from '@/libs/utils'
import type { CheckStatus, ChecksState, ReviewRequest } from '@/libs/repositories'

const CHECK_KEYS = { failure: 'pullRequestList.entry.checksFailed', pending: 'pullRequestList.entry.checksRunning', success: 'pullRequestList.entry.checksPassed' } as const
const CHECK_STATUS: Record<ChecksState, CheckStatus> = { failure: 'failure', pending: 'in_progress', success: 'success' }

const dot = <span aria-hidden="true">·</span>

/** One pull request as a readable entry: the title, then one flowing line of status, repository, person, branch and time. */
export function PullRequestEntry({ request, to, repository = repositoryName(request) }: { request: ReviewRequest; to: string; repository?: string }) {
  const { t } = useTranslation('reviews')
  const verdict = useRepositoryVerdict(request)
  const checks = request.state === 'open' && request.checksState ? { status: CHECK_STATUS[request.checksState], label: t(CHECK_KEYS[request.checksState]) } : null
  const merged = request.state === 'merged'
  return <Link to={to} className="block rounded-[var(--radius-item)] px-3 py-3 transition-colors duration-[var(--motion-fast)] hover:bg-[var(--surface-hover)] active:bg-[var(--surface-selected)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] max-sm:min-h-18 max-sm:px-1">
    <span className="flex items-baseline gap-2">
      <span title={request.title} className="line-clamp-2 min-w-0 font-medium [overflow-wrap:anywhere] sm:line-clamp-1">{request.title}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">#{request.number}</span>
    </span>
    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      {checks && <><span className="inline-flex items-center gap-1 font-medium text-foreground"><CheckStatusIcon status={checks.status} className="size-3.5" />{checks.label}</span>{dot}</>}
      {verdict && <><ScannerVerdict verdict={verdict} />{dot}</>}
      {request.isDraft && request.state === 'open' && <><span>{t('pullRequests.draft')}</span>{dot}</>}
      {merged && <><span>{t('pullRequestList.entry.merged')}</span>{dot}</>}
      <span className="font-medium text-foreground [overflow-wrap:anywhere]">{repository}</span>{dot}
      <span>{request.author.login}</span>{dot}
      <span className={cn('min-w-0 max-w-[24ch] truncate font-mono')} title={request.sourceBranch}>{request.sourceBranch}</span>{dot}
      <span>{formatRelative(merged && request.mergedAt ? request.mergedAt : request.updatedAt)}</span>
    </span>
  </Link>
}
