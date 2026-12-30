import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { Link, useParams, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { AlertCircle, ArrowUpRight, Lock, LoaderCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { GithubIcon } from '@/components/github-icon'
import { PageHeading } from '@/components/page-heading'
import { DeletedHistory } from '@/components/scan-history/deleted-history'
import { DisconnectedRepositoryView } from '@/components/scan-history/disconnected-repository'
import { ScanHistory } from '@/components/scan-history/scan-history'
import { ReviewQueue } from '@/components/review-queue'
import { ScannerPanel } from '@/components/scanner/scanner-panel'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useDisconnectedRepositories, useScanCounts } from '@/libs/disconnected-history/hooks'
import { useHistoryDeletion } from '@/libs/history-deletion/hooks'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { formatRelative } from '@/libs/repositories/format'
import { useRepositoryConnections } from '@/libs/repositories/hooks'
import { useSetupPullRequest } from '@/libs/scanner-setup/hooks'
import { canSetUpScanner } from '@/libs/workspaces/permissions'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function RepositoryPage() {
  const { t } = useTranslation('reviews')
  const { repositoryId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { connections, known, isLoading, error, refetch } = useRepositoryConnections()
  const repository = connections.flatMap((connection) => connection.repositories).find((item) => item.id === repositoryId && item.isLinked)

  const { role } = useWorkspaceRole()
  const canSetUp = canSetUpScanner(role)
  const setup = useSetupPullRequest({ id: repository?.id ?? '', name: repository?.name ?? '' }, canSetUp && Boolean(repository))

  // Only asked when no connected repository answers to this address.
  const disconnected = useDisconnectedRepositories({ enabled: !isLoading && !repository })
  const gone = repository ? undefined : disconnected.repositories.find((item) => item.id === repositoryId)
  // Nothing answers to this address: its history may have been deleted.
  const deleted = useHistoryDeletion(!isLoading && !repository && !disconnected.isLoading && !gone && repositoryId ? { repositoryId } : null)
  const loading = isLoading || disconnected.isLoading || deleted.isLoading

  // The History tab is there once something was scanned; its address waits for that answer.
  const scans = useScanCounts(repository?.id ?? '')
  const asked = searchParams.get('tab')
  // Totals that can't be read keep the tab, where the history says so and offers to try again.
  const hasHistory = Boolean(scans.data?.total) || (!scans.data && scans.isError)
  const tab = asked === 'scanner' ? 'scanner' : asked === 'history' && (hasHistory || scans.isLoading) ? 'history' : 'pull-requests'
  const name = repository?.name ?? gone?.name ?? deleted.deletion?.repository_name

  usePageBreadcrumb(loading ? [{ label: t('repositoryDetail.breadcrumb'), pending: true }] : name ? [{ label: t('repositoryDetail.breadcrumb'), to: '/repositories' }, { label: name }].slice(gone || deleted.deletion ? 0 : 1) : [{ label: t('repositoryDetail.breadcrumb') }])

  const showLoading = useLoadingIndicator(loading)
  if (loading || showLoading) return <div className="w-full">
    {showLoading && <PageHeading title={<Skeleton aria-hidden="true" className="h-7 w-56" />} description={<Skeleton aria-hidden="true" className="h-4 w-90 max-w-full" />} actions={<Skeleton aria-hidden="true" className="h-9 w-35 max-sm:size-11" />} />}
    <LoadingStatus visible={showLoading} label={t('repositoryDetail.loading')}>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:justify-between"><Skeleton className="h-9 w-70 max-sm:h-11 max-sm:w-full" /><Skeleton className="h-9 w-80 max-sm:h-11 max-sm:w-full" /></div>
      {[0, 1, 2].map((item) => <Skeleton key={item} className="mb-2 h-16 w-full" />)}
    </LoadingStatus>
  </div>

  if (deleted.deletion) return <DeletedHistory deletion={deleted.deletion} />
  if (gone) return <DisconnectedRepositoryView repository={gone} connections={known} onRetry={() => void refetch()} />

  const failure = error || disconnected.error
  if (!repository) return <div className="w-full">
    <PageHeading title={failure ? t('repositoryDetail.loadFailed') : t('repositoryDetail.notAvailable')} />
    {failure && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{failure}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => { void refetch(); void disconnected.refetch() }}>{t('repositories.tryAgain')}</Button></AlertDescription></Alert>}
    {!failure && <p className="mb-4 max-w-[60ch] text-muted-foreground">{t('repositoryDetail.notAvailableBody')}</p>}
    <Button variant="outline" className="max-sm:h-11" nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>{t('repositories.backToRepository')}</Button>
  </div>

  const synced = repository.lastSyncedAt ? t('repositoryDetail.synced', { time: formatRelative(repository.lastSyncedAt) }) : t('repositoryDetail.neverSynced')
  return <div className="w-full">
    <PageHeading
      title={repository.name}
      description={<span className="flex flex-wrap items-center gap-x-1.5">
        <span>{repository.owner}</span>
        {repository.isPrivate && <><span aria-hidden="true">·</span><span className="inline-flex items-center gap-1"><Lock aria-hidden="true" className="size-3.5" />{t('repositoryDetail.private')}</span></>}
        <span aria-hidden="true">·</span><span>{t('repositoryDetail.defaultBranch')} <code className="font-mono text-xs text-foreground">{repository.defaultBranch}</code></span>
        <span aria-hidden="true">·</span><span>{synced}</span>
      </span>}
      actions={<Button variant="outline" className="rounded-[var(--radius-control)] max-sm:size-11 max-sm:px-0" nativeButton={false} render={<a role="link" href={repository.url} target="_blank" rel="noreferrer" aria-label={t('repositoryDetail.openOnGithubAria', { name: repository.fullName })} />}>
        <GithubIcon className="size-4" /><span className="max-sm:hidden">{t('repositories.openOnGithub')}</span><ArrowUpRight aria-hidden="true" className="size-4 text-muted-foreground max-sm:hidden" />
      </Button>}
    />
    {setup.pullRequest && <p className="mb-4 -mt-5 text-muted-foreground sm:-mt-6">{t('repositoryDetail.setupOpen', { number: setup.pullRequest.number })} <a className="underline" href={setup.pullRequest.url} target="_blank" rel="noreferrer">{t('repositoryDetail.viewOnGithub')}</a></p>}
    {repository.syncStatus !== 'succeeded' && <p className={repository.syncStatus === 'failed' ? 'mb-4 -mt-5 flex items-start gap-1.5 text-[var(--danger-text)] sm:-mt-6' : 'mb-4 -mt-5 flex items-center gap-1.5 text-muted-foreground sm:-mt-6'}>
      {repository.syncStatus === 'failed' ? <><AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span className="[overflow-wrap:anywhere]">{t('repositoryDetail.syncFailed', { error: repository.syncError })}</span></>
        : repository.syncStatus === 'syncing' ? <><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />{t('repositoryDetail.syncing')}</> : t('repositoryDetail.neverSynced')}
    </p>}
    <Tabs value={tab} onValueChange={(next) => setSearchParams((current) => {
      const nextParams = new URLSearchParams(current)
      // The history's own filter does not travel to the other tabs.
      nextParams.delete('show')
      if (next === 'pull-requests') nextParams.delete('tab'); else nextParams.set('tab', String(next))
      return nextParams
    }, { replace: true })}>
      <TabsList variant="line" className="mb-4 w-full justify-start border-b">
        <TabsTrigger value="pull-requests">{t('repositoryDetail.tabs.pullRequests')}</TabsTrigger>
        <TabsTrigger value="scanner">{t('repositoryDetail.tabs.scanner')}</TabsTrigger>
        {(hasHistory || tab === 'history') && <TabsTrigger value="history">{t('repositoryDetail.tabs.history')}</TabsTrigger>}
      </TabsList>
      <TabsContent value="pull-requests"><ReviewQueue key={repository.id} repositoryId={repository.id} defaultBranch={repository.defaultBranch} openCount={repository.openRequestCount} isImporting={repository.syncStatus === 'syncing'} lastSyncedAt={repository.lastSyncedAt} /></TabsContent>
      <TabsContent value="scanner"><ScannerPanel key={repository.id} repository={{ id: repository.id, name: repository.name }} /></TabsContent>
      <TabsContent value="history"><ScanHistory key={repository.id} repositoryId={repository.id} onHold={false} gap={repository.lastGap} emptyDescription={t('repositoryDetail.emptyHistory')} /></TabsContent>
    </Tabs>
  </div>
}
