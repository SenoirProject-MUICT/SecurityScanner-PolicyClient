import { Link, useParams, useSearchParams } from 'react-router'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/components/ui/avatar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ChangedFilesList } from '@/components/changed-files-list'
import { PullRequestActions } from '@/components/pull-request-actions'
import { CheckStatusIcon, PullRequestChecks } from '@/components/pull-request-checks'
import { PullRequestDescription } from '@/components/pull-request-description'
import { ChecksSkeleton, FilesSkeleton, MergeBarSkeleton, PullRequestSkeleton } from '@/components/pull-request-skeleton'
import { ReviewStateBadge } from '@/components/review-request-card'
import { formatRelative, shortSha } from '@/libs/repositories/format'
import { usePullRequestStatus, useReviewRequest, useReviewRequestFiles } from '@/libs/repositories/hooks'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { useGithubLinkReturn } from '@/libs/repositories/use-github-link-return'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canActOnPullRequests } from '@/libs/workspaces/permissions'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { CheckStatus, ChecksState } from '@/libs/repositories'

type ReviewTab = 'detail' | 'pipeline' | 'changes'

const branchChip = 'inline-block max-w-[45%] truncate rounded-[var(--radius-item,6px)] border bg-[var(--surface-subtle)] px-1.5 py-0.5 align-middle font-mono text-xs sm:max-w-[280px]'

const checksStateIconStatus: Record<ChecksState, CheckStatus> = {
  failure: 'failure',
  pending: 'in_progress',
  success: 'success',
}

function parseReviewTab(value: string | null): ReviewTab {
  if (value === 'pipeline' || value === 'checks') return 'pipeline'
  if (value === 'changes') return 'changes'
  return 'detail'
}

export function ReviewDetailPage() {
  const { repositoryId, requestId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = parseReviewTab(searchParams.get('tab'))
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const checksLabel = usePreferencesStore((state) => state.checksLabel)
  const checksTitle = checksNoun(checksLabel)
  const { role } = useWorkspaceRole()
  const { request, isLoading, isPartial, error } = useReviewRequest(requestId)
  const live = usePullRequestStatus(requestId)
  const filesQuery = useReviewRequestFiles(requestId, { enabled: activeTab === 'changes' })
  useGithubLinkReturn(requestId ?? '')
  const repositoryName = request?.repositoryFullName.split('/').pop() || request?.repositoryFullName
  const repositoryPath = `/repositories/${repositoryId}`
  // Workspace › repository name › pull request title.
  usePageBreadcrumb(request
    ? [{ label: repositoryName ?? 'Repository', to: repositoryPath }, { label: request.title }]
    : isLoading ? [{ label: '', to: repositoryPath, pending: true }, { label: '', pending: true }] : [{ label: 'Repository', to: repositoryPath }, { label: 'Pull request' }])

  function handleTabChange(next: unknown) {
    const tab = parseReviewTab(String(next))
    if (tab === activeTab) return
    const nextParams = new URLSearchParams(searchParams)
    if (tab === 'detail') nextParams.delete('tab')
    else nextParams.set('tab', tab)
    setSearchParams(nextParams)
  }

  if (isLoading) return <PullRequestSkeleton />
  if (!request) {
    return <section className="flex max-w-[72ch] flex-col items-start gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">Pull request not available</h1>
      <p role="alert" className="text-sm text-muted-foreground">{error || 'This pull request could not be found. It may have been removed when GitHub was disconnected.'}</p>
      <Button variant="outline" nativeButton={false} render={<Link to={withWorkspaceId(`/repositories/${repositoryId}`, workspaceId)} />}>Back to repository</Button>
    </section>
  }

  const waitingForFiles = filesQuery.isLoading || (isPartial && filesQuery.files.length === 0 && request.fileSummary.total > 0)

  return <>
    <header className="mb-8 flex flex-col gap-3 break-words [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="min-w-0 text-xl font-semibold tracking-tight sm:text-2xl">{request.title} <span className="font-normal text-muted-foreground">#{request.number}</span></h1>
        <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0" nativeButton={false} render={<a href={request.url} target="_blank" rel="noreferrer" />}>Open on GitHub<ArrowUpRight data-icon="inline-end" /></Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
        <ReviewStateBadge state={live.status?.state ?? request.state} isDraft={live.status?.isDraft ?? request.isDraft} />
        <span className="flex items-center gap-1.5"><Avatar name={request.author.login} src={request.author.avatarUrl} size={24} /><span className="font-medium text-foreground">{request.author.login}</span></span>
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
          <span>{checksTitle} and merge status are unavailable. {live.error}</span>
          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={() => void live.refetch()}>Try again</Button>
        </div>}
    <Tabs value={activeTab} onValueChange={handleTabChange}>
      <TabsList variant="line" className="mb-6 w-full justify-start border-b">
        <TabsTrigger value="detail">Detail</TabsTrigger>
        <TabsTrigger value="pipeline">
          {live.status?.checksState && <CheckStatusIcon status={checksStateIconStatus[live.status.checksState]} className="size-3.5" />}
          {checksTitle}
        </TabsTrigger>
        <TabsTrigger value="changes">
          Changes
          <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">{request.fileSummary.total}</span>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="detail">
        <section aria-label="Description" className="mb-10"><PullRequestDescription text={request.description} /></section>
      </TabsContent>
      <TabsContent value="pipeline">
        {live.status
          ? <PullRequestChecks status={live.status} requestUrl={request.url} />
          : live.isLoading
            ? <ChecksSkeleton />
            : <section aria-label={checksTitle} className="mb-10"><h2 className="text-lg font-medium">{checksTitle}</h2><p className="text-sm text-muted-foreground">{checksTitle} are unavailable.</p></section>}
      </TabsContent>
      <TabsContent value="changes">
        {waitingForFiles
          ? <FilesSkeleton count={request.fileSummary.total} />
          : filesQuery.error
            ? <div role="alert" className="mb-10 flex min-h-[62px] flex-wrap items-center justify-between gap-3 rounded-[var(--radius-surface,0.75rem)] border p-3 px-4 text-sm text-[var(--danger-text)]">
              <span>Changed files are unavailable. {filesQuery.error}</span>
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={() => void filesQuery.refetch()}>Try again</Button>
            </div>
            : <ChangedFilesList files={filesQuery.files} summary={request.fileSummary} requestUrl={request.url} />}
      </TabsContent>
    </Tabs>
  </>
}
