import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/components/ui/avatar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ChangedFilesList } from '@/components/changed-files-list'
import { PullRequestActions } from '@/components/pull-request-actions'
import { PullRequestSpine } from '@/components/pull-request-spine'
import { CheckStatusIcon } from '@/components/pull-request-checks'
import { DeletedHistory } from '@/components/scan-history/deleted-history'
import { StateView } from '@/components/state-view/state-view'
import { PullRequestScanner } from '@/components/pull-request-scanner'
import { PullRequestWorkflows } from '@/components/pull-request-workflows'
import { ScannerVerdict } from '@/components/scanner-verdict'
import { trustedVerdict, usePullRequestScans, useWorkflowChecks, type ScanRun } from '@/libs/repositories/scanner'
import { scanIsStalled } from '@/libs/repositories/scan-stalled'
import { PullRequestDescription } from '@/components/pull-request-description'
import { FilesSkeleton, MergeBarSkeleton, PullRequestSkeleton } from '@/components/pull-request-skeleton'
import { ReviewStateBadge } from '@/components/review-request-card'
import { useDisconnectedRepositories } from '@/libs/disconnected-history/hooks'
import { useHistoryDeletion } from '@/libs/history-deletion/hooks'
import { formatRelative } from '@/libs/repositories/format'
import { usePullRequestStatus, useRepositoryConnections, useReviewRequest, useReviewRequestFiles } from '@/libs/repositories/hooks'
import { useMediaQuery } from '@/libs/hooks/use-media-query'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { useGithubLinkReturn } from '@/libs/repositories/use-github-link-return'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canActOnPullRequests, canRead } from '@/libs/workspaces/permissions'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { checksNoun, usePreferencesStore } from '@/stores/preferences-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { CheckStatus, ChecksState, PullRequestStatus, ReviewRequest } from '@/libs/repositories'

type ReviewTab = 'detail' | 'pipeline' | 'changes'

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
  const { t } = useTranslation('reviews')
  const { repositoryId, requestId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = parseReviewTab(searchParams.get('tab'))
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const checksLabel = usePreferencesStore((state) => state.checksLabel)
  const checksTitle = checksNoun(checksLabel)
  const { role } = useWorkspaceRole()
  const { request, isLoading, isPartial, error } = useReviewRequest(requestId)
  const live = usePullRequestStatus(requestId)
  const headSha = live.status?.headSha ?? request?.headSha
  const scans = usePullRequestScans(request ?? undefined, workspaceId, headSha)
  const { known: connections } = useRepositoryConnections()
  const navigate = useNavigate()
  // A missing pull request may be one whose copy went when its repository was disconnected.
  const disconnected = useDisconnectedRepositories({ enabled: !isLoading && !request })
  const gone = request ? undefined : disconnected.repositories.find((repo) => repo.id === repositoryId)
  const deleted = useHistoryDeletion(!isLoading && !request && !disconnected.isLoading && !gone && repositoryId ? { repositoryId } : null)
  const currentScan = scans.data?.find((scan) => scan.head_sha === headSha && scan.is_current_trusted && scan.authority === 'trusted')
  const verdict = trustedVerdict(currentScan)
  const connection = connections?.find((item) => item.repositories.some((repo) => repo.id === repositoryId))
  const repository = connection?.repositories.find((repo) => repo.id === repositoryId)
  const defaultBranch = repository?.defaultBranch ?? request?.targetBranch ?? 'main'
  const connected = Boolean(connection?.status === 'active' && repository?.isLinked)
  const wide = useMediaQuery('(min-width: 1024px)')
  const filesQuery = useReviewRequestFiles(requestId, { enabled: activeTab === 'changes' })
  useGithubLinkReturn(requestId ?? '')
  const repositoryName = request?.repositoryFullName.split('/').pop() || request?.repositoryFullName
  const repositoryPath = `/repositories/${repositoryId}`
  // Workspace › repository name › pull request title.
  usePageBreadcrumb(gone
    ? [{ label: gone.name, to: repositoryPath }, { label: t('pullRequests.breadcrumb') }]
    : request
    ? [{ label: repositoryName ?? t('pullRequests.repository'), to: repositoryPath }, { label: request.title }]
    : isLoading ? [{ label: '', to: repositoryPath, pending: true }, { label: '', pending: true }] : [{ label: t('pullRequests.repository'), to: repositoryPath }, { label: t('pullRequests.breadcrumb') }])

  function handleTabChange(next: unknown) {
    const tab = parseReviewTab(String(next))
    if (tab === activeTab) return
    const nextParams = new URLSearchParams(searchParams)
    if (tab === 'detail') nextParams.delete('tab')
    else nextParams.set('tab', tab)
    setSearchParams(nextParams)
  }

  const loading = isLoading || (!request && disconnected.isLoading) || deleted.isLoading
  const showLoading = useLoadingIndicator(loading)
  if (loading || showLoading) return <PullRequestSkeleton visible={showLoading} />
  if (deleted.deletion) return <DeletedHistory deletion={deleted.deletion} />
  if (!request && disconnected.error) return <StateView kind="error" headingLevel={1} title={t('pullRequests.detail.loadFailed')} description={t('pullRequests.detail.tryInMoment')} action={{ label: t('pullRequests.tryAgain'), onClick: () => void disconnected.refetch() }} />
  if (gone) return <StateView kind="not-found" headingLevel={1} title={t('pullRequests.detail.copyGone')} description={t('pullRequests.detail.copyGoneBody')} action={{ label: t('pullRequests.detail.viewHistory'), onClick: () => void navigate(withWorkspaceId(repositoryPath, workspaceId)) }} />
  if (!request) {
    return <section className="flex max-w-[72ch] flex-col items-start gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{t('pullRequests.detail.notAvailable')}</h1>
      <p role="alert" className="text-sm text-muted-foreground">{error || t('pullRequests.detail.notFoundBody')}</p>
      <Button variant="outline" nativeButton={false} render={<Link to={withWorkspaceId(`/repositories/${repositoryId}`, workspaceId)} />}>{t('pullRequests.detail.backToRepository')}</Button>
    </section>
  }

  // The merge actions: inside the Merge step on a wide screen, under the "Next" line on a phone.
  const merge = live.status
    ? <PullRequestActions embedded={wide} request={request} status={live.status} canAct={canActOnPullRequests(role)} />
    : live.isLoading
      ? <MergeBarSkeleton />
      : <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-surface,0.75rem)] border p-3 px-4 text-sm text-[var(--danger-text)]">
        <span>{t('pullRequests.detail.statusUnavailable', { checks: checksTitle })} {live.error}</span>
        <Button size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={() => void live.refetch()}>{t('pullRequests.tryAgain')}</Button>
      </div>

  const waitingForFiles = filesQuery.isLoading || (isPartial && filesQuery.files.length === 0 && request.fileSummary.total > 0)

  return <>
    <header className="mb-6 flex flex-col gap-3 break-words [overflow-wrap:anywhere] lg:mb-8">
      <h1 className="min-w-0 text-xl font-semibold tracking-tight sm:text-2xl">{request.title} <span className="font-normal text-muted-foreground">#{request.number}</span></h1>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
        <ReviewStateBadge state={live.status?.state ?? request.state} isDraft={live.status?.isDraft ?? request.isDraft} />
        <span className="flex items-center gap-1.5"><Avatar name={request.author.login} src={request.author.avatarUrl} size={24} /><span className="font-medium text-foreground">{request.author.login}</span></span>
        {verdict && <ScannerVerdict verdict={verdict} pill />}
        <span>{t('pullRequests.updated', { time: formatRelative(request.updatedAt) })}</span>
      </div>
    </header>
    <div className={wide ? 'grid grid-cols-[17rem_minmax(0,1fr)] items-start gap-10' : undefined}>
    <PullRequestSpine request={request} status={live.status} isLoading={live.isLoading} wide={wide} onOpenPipeline={() => handleTabChange('pipeline')} merge={merge} />
    <div className="min-w-0">
    <Tabs value={activeTab} onValueChange={handleTabChange}>
      <TabsList variant="line" className="mb-6 w-full justify-start border-b">
        <TabsTrigger value="detail">{t('pullRequests.detail.tabDetail')}</TabsTrigger>
        <TabsTrigger value="pipeline">
          {live.status?.checksState && <CheckStatusIcon status={checksStateIconStatus[live.status.checksState]} className="size-3.5" />}
          {checksTitle}
        </TabsTrigger>
        <TabsTrigger value="changes">
          {t('pullRequests.detail.tabChanges')}
          <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">{request.fileSummary.total}</span>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="detail">
        <section aria-label={t('pullRequests.detail.description')} className="mb-10"><PullRequestDescription text={request.description} /></section>
      </TabsContent>
      <TabsContent value="pipeline">
        {activeTab === 'pipeline' && <Pipeline
          request={{ ...request, headSha: headSha ?? request.headSha, state: live.status?.state ?? request.state }}
          scans={scans} currentScan={currentScan} defaultBranch={defaultBranch} canViewLogs={canRead(role)}
          canReview={canActOnPullRequests(role)} connected={connected} connectionId={connection?.id} status={live.status} statusLoading={live.isLoading}
        />}
      </TabsContent>
      <TabsContent value="changes">
        {waitingForFiles
          ? <FilesSkeleton count={request.fileSummary.total} />
          : filesQuery.error
            ? <div role="alert" className="mb-10 flex min-h-[62px] flex-wrap items-center justify-between gap-3 rounded-[var(--radius-surface,0.75rem)] border p-3 px-4 text-sm text-[var(--danger-text)]">
              <span>{t('pullRequests.detail.filesUnavailable')} {filesQuery.error}</span>
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={() => void filesQuery.refetch()}>{t('pullRequests.tryAgain')}</Button>
            </div>
            : <ChangedFilesList files={filesQuery.files} summary={request.fileSummary} requestUrl={request.url} />}
      </TabsContent>
    </Tabs>
    </div>
    </div>
  </>
}

function Pipeline({ request, scans, currentScan, defaultBranch, canViewLogs, canReview, connected, connectionId, status, statusLoading }: {
  request: ReviewRequest
  scans: ReturnType<typeof usePullRequestScans>
  currentScan: ScanRun | undefined
  defaultBranch: string
  canViewLogs: boolean
  canReview: boolean
  connected: boolean
  connectionId?: string
  status: PullRequestStatus | null
  statusLoading: boolean
}) {
  const checks = useWorkflowChecks(request, canViewLogs)
  const scannerJobs = new Map((checks.data?.head_sha === request.headSha ? checks.data.runs : []).flatMap((run) => {
    const job = run.jobs.find((item) => item.is_scanner)
    return job ? [[`${run.id}:${run.run_attempt}`, job] as const, [String(run.id), job] as const] : []
  }))
  const isScanning = [...scannerJobs.values()].some((job) => job.status !== 'completed')
    || Boolean(scans.data?.some((scan) => scan.head_sha === request.headSha && scan.status === 'scanning' && !scanIsStalled(scan)))

  return <>
    <PullRequestScanner request={request} scans={scans} current={currentScan} defaultBranch={defaultBranch}
      canReview={canReview} connected={connected} connectionId={connectionId} scannerJobs={canViewLogs ? scannerJobs : undefined} isScanning={isScanning} />
    <PullRequestWorkflows request={request} status={status} statusLoading={statusLoading} canViewLogs={canViewLogs} checks={checks} />
  </>
}
