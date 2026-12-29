import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { GitBranch, GitPullRequest } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { ChecksBadge } from '@/components/pull-request-checks'
import { formatRelative } from '@/libs/repositories/format'
import type { ReviewRequest, ReviewRequestState } from '@/libs/repositories'

const STATE_KEYS = { open: 'pullRequestList.state.openTitle', closed: 'pullRequestList.state.closedTitle', merged: 'pullRequestList.state.mergedTitle' } as const

export function ReviewStateBadge({ state, isDraft }: { state: ReviewRequestState; isDraft: boolean }) {
  const { t } = useTranslation('reviews')
  if (state === 'open' && isDraft) return <Badge variant="outline">{t('pullRequests.draft')}</Badge>
  return <Badge variant={state === 'open' ? 'default' : state === 'merged' ? 'secondary' : 'destructive'}>{t(STATE_KEYS[state])}</Badge>
}

export function ReviewRequestCard({ request, to }: { request: ReviewRequest; to: string }) {
  const { t } = useTranslation('reviews')
  const { fileSummary } = request
  return <Link to={to} className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground transition-colors hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex min-w-0 items-center gap-2 font-medium"><GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{request.title}</span></span>
      <ReviewStateBadge state={request.state} isDraft={request.isDraft} />
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <span>#{request.number}</span>
      <span className="flex items-center gap-1.5"><Avatar name={request.author.login} src={request.author.avatarUrl} size={24} />{t('pullRequestList.by', { author: request.author.login })}</span>
      <span className="flex min-w-0 items-center gap-1"><GitBranch aria-hidden="true" className="size-3.5 shrink-0" /><span className="min-w-0 wrap-anywhere">{request.sourceBranch} → {request.targetBranch}</span></span>
      <span>{t('pullRequests.updated', { time: formatRelative(request.updatedAt) })}</span>
    </div>
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <span>{t(fileSummary.total === 1 ? 'pullRequestList.changes.fileOne' : 'pullRequestList.changes.fileOther', { count: fileSummary.total })}</span>
      <span className="font-mono text-primary">+{fileSummary.additions}</span>
      <span className="font-mono text-destructive">−{fileSummary.deletions}</span>
      {request.state === 'open' && request.checksState && <ChecksBadge state={request.checksState} />}
    </div>
  </Link>
}
