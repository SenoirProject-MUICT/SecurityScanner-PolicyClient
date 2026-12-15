import { Link, useParams } from 'react-router'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ChangedFilesList } from '@/components/changed-files-list'
import { PullRequestActions } from '@/components/pull-request-actions'
import { PullRequestChecks } from '@/components/pull-request-checks'
import { PullRequestDescription } from '@/components/pull-request-description'
import { ChecksSkeleton, FilesSkeleton, MergeBarSkeleton, PullRequestSkeleton } from '@/components/pull-request-skeleton'
import { ReviewStateBadge } from '@/components/review-request-card'
import { formatRelative, shortSha } from '@/libs/repositories/format'
import { usePullRequestStatus, useReviewRequest } from '@/libs/repositories/hooks'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { useGithubLinkReturn } from '@/libs/repositories/use-github-link-return'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canActOnPullRequests } from '@/libs/workspaces/permissions'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

const branchChip = 'inline-block max-w-[45%] truncate rounded-[var(--radius-item,6px)] border bg-[var(--surface-subtle)] px-1.5 py-0.5 align-middle font-mono text-xs sm:max-w-[280px]'

export function ReviewDetailPage() {
  const { repositoryId, requestId } = useParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role } = useWorkspaceRole()
  const { request, isLoading, isPartial, error } = useReviewRequest(requestId)
  const live = usePullRequestStatus(requestId)
  useGithubLinkReturn(requestId ?? '')
  const repositoryName = request?.repositoryFullName.split('/').pop() || request?.repositoryFullName
  const repositoryPath = `/repositories/${repositoryId}`
  // Workspace › repository name › pull request title.
  usePageBreadcrumb(request
    ? [{ label: repositoryName ?? 'Repository', to: repositoryPath }, { label: request.title }]
    : isLoading ? [{ label: '', to: repositoryPath, pending: true }, { label: '', pending: true }] : [{ label: 'Repository', to: repositoryPath }, { label: 'Pull request' }])

  if (isLoading) return <PullRequestSkeleton />
  if (!request) {
    return <section className="flex max-w-[72ch] flex-col items-start gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">Pull request not available</h1>
      <p role="alert" className="text-sm text-muted-foreground">{error || 'This pull request could not be found. It may have been removed when GitHub was disconnected.'}</p>
      <Button variant="outline" nativeButton={false} render={<Link to={withWorkspaceId(`/repositories/${repositoryId}`, workspaceId)} />}>Back to repository</Button>
    </section>
  }

  return <>
    <header className="mb-8 flex flex-col gap-3 break-words [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="min-w-0 text-xl font-semibold tracking-tight sm:text-2xl">{request.title} <span className="font-normal text-muted-foreground">#{request.number}</span></h1>
        <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" nativeButton={false} render={<a href={request.url} target="_blank" rel="noreferrer" />}>Open on GitHub<ArrowUpRight data-icon="inline-end" /></Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
        <ReviewStateBadge state={live.status?.state ?? request.state} isDraft={live.status?.isDraft ?? request.isDraft} />
        <span className="flex items-center gap-1.5"><span aria-hidden="true" className="inline-flex size-6 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-foreground">{request.author.login.slice(0, 2).toUpperCase()}</span><span className="font-medium text-foreground">{request.author.login}</span></span>
        <span className="max-sm:hidden">wants to merge</span>
        <span className="flex min-w-0 max-w-full items-center gap-1.5"><span className={branchChip} title={request.sourceBranch}>{request.sourceBranch}</span><ArrowRight aria-label="into" className="size-3.5 shrink-0" /><span className={branchChip} title={request.targetBranch}>{request.targetBranch}</span></span>
        <span className="max-sm:hidden">Head <code className="font-mono">{shortSha(request.headSha)}</code></span>
        <span>Updated {formatRelative(request.updatedAt)}</span>
      </div>
    </header>
    {live.status
      ? <PullRequestActions request={request} status={live.status} canAct={canActOnPullRequests(role)} />
      : live.isLoading
        ? <MergeBarSkeleton />
        : <div role="alert" className="mb-10 flex min-h-[62px] flex-wrap items-center justify-between gap-3 rounded-[var(--radius-surface,0.75rem)] border p-3 px-4 text-sm text-[var(--danger-text)]">
          <span>Checks and merge status are unavailable. {live.error}</span>
          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={() => void live.refetch()}>Try again</Button>
        </div>}
    <section aria-label="Description" className="mb-10"><PullRequestDescription text={request.description} /></section>
    {live.status
      ? <PullRequestChecks status={live.status} requestUrl={request.url} />
      : live.isLoading ? <ChecksSkeleton /> : <section aria-label="Checks" className="mb-10"><h2 className="text-lg font-medium">Checks</h2><p className="text-sm text-muted-foreground">Checks are unavailable.</p></section>}
    {isPartial ? <FilesSkeleton count={request.fileSummary.total} /> : <ChangedFilesList files={request.files} summary={request.fileSummary} requestUrl={request.url} />}
  </>
}
