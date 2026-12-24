import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { AlertCircle, ExternalLink, LoaderCircle, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AllPullRequests } from '@/components/all-pull-requests'
import { GithubSyncMenu, GithubSyncNotice } from '@/components/github-sync'
import { LinkRepositoriesDialog } from '@/components/link-repositories-dialog'
import { GithubConnectState } from '@/components/github/connect-state'
import { Avatar } from '@/components/ui/avatar'
import { PageHeading } from '@/components/page-heading'
import { RepositoryList, RepositoryListSkeleton } from '@/components/repository-list'
import { formatAsOf } from '@/libs/repositories/format'
import { useMergedCount } from '@/libs/repositories/merged-count'
import { isFirstImport, useGithubStatus, useRepositoryConnectionActions, useRepositoryConnections } from '@/libs/repositories/hooks'
import { connectionProblem, countsAsOf } from '@/libs/repositories/sync-health'
import type { GithubCallbackReason } from '@/libs/repositories/callback'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import type { RepositoryConnection } from '@/libs/repositories'

type AreaView = 'open' | 'merged' | 'repositories'

type RepositoryConnectionsProps = {
  /** Where focus goes once a picker or finishing step has gone. */
  focusOn?: 'connect' | 'heading'
  /** Why GitHub sent the person back without a connection. */
  failure?: GithubCallbackReason
  onDismissFailure?: () => void
  /** The account picker or the finishing step; it takes the empty state's place. */
  linkingStep?: ReactNode
  /** The one-line notice for a failure while already connected. */
  children?: ReactNode
}

export function RepositoryConnections({ focusOn, failure, onDismissFailure, linkingStep, children }: RepositoryConnectionsProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const { canConnectGitHub, isLoading: isAccessLoading } = useWorkspacePermissions()
  const { connections, isLoading, error, refetch } = useRepositoryConnections()
  const { configured, isLoading: isStatusLoading } = useGithubStatus()
  const { sync, syncingConnectionId, disconnect, isDisconnecting } = useRepositoryConnectionActions()
  const { startConnect, isConnecting } = useConnectGithub()
  const [disconnectTarget, setDisconnectTarget] = useState<RepositoryConnection | null>(null)
  const [linkTargetId, setLinkTargetId] = useState<string | null>(null)
  const syncMenuRef = useRef<HTMLButtonElement>(null)
  const now = useNow()
  const connection = isAccessLoading ? null : connections[0] ?? null
  const [params, setParams] = useSearchParams()
  const paramView = params.get('view')
  const view: AreaView = paramView === 'merged' || paramView === 'repositories' ? paramView : 'open'

  const isSyncing = connection !== null && syncingConnectionId === connection.id
  const repositories = connection?.repositories.filter((repository) => repository.isLinked) ?? []
  const problem = connection ? connectionProblem(connection, now) : null
  const countsFrom = connection && problem ? countsAsOf(connection) : null
  const total = repositories.reduce((sum, repository) => sum + repository.openRequestCount, 0)
  const linkedIds = repositories.map((repository) => repository.id)
  const syncKey = repositories.map((repository) => `${repository.id}:${repository.syncStatus}:${repository.lastSyncedAt}:${repository.openRequestCount}`).join('|')
  const withOpen = repositories.filter((repository) => repository.openRequestCount > 0).length
  const mergedCount = useMergedCount(connection?.id ?? null, syncKey, repositories.length > 0)

  async function runSync(target: RepositoryConnection) {
    try {
      const synced = await sync(target.id)
      const failed = synced.repositories.filter((repository) => repository.syncStatus === 'failed').length
      if (failed) toast.warning('Sync finished with errors', { description: `${failed} ${failed === 1 ? 'repository' : 'repositories'} could not be synced.` })
      else toast.success('Sync complete')
    } catch (cause) { toast.error('Could not sync', { description: message(cause) }) }
    // The notice and its button go away after a good sync; keep keyboard users where the sync controls are.
    requestAnimationFrame(() => { if (document.activeElement === document.body) syncMenuRef.current?.focus() })
  }

  async function confirmDisconnect() {
    if (!disconnectTarget) return
    try { await disconnect(disconnectTarget.id); toast.success('GitHub disconnected'); setDisconnectTarget(null) }
    catch (cause) { toast.error('Could not disconnect', { description: message(cause) }); setDisconnectTarget(null) }
  }

  const syncMenu = connection && <GithubSyncMenu connection={connection} problem={problem} canManage={canConnectGitHub} isSyncing={isSyncing} triggerRef={syncMenuRef} onSync={() => void runSync(connection)} onDisconnect={() => setDisconnectTarget(connection)} />
  const notice = connection && (problem === 'failed' || problem === 'suspended')
    ? <GithubSyncNotice connection={connection} problem={problem} asOf={repositories.length ? countsFrom : null} canManage={canConnectGitHub} isSyncing={isSyncing} onSync={() => void runSync(connection)} />
    : null

  const isPending = isLoading || isAccessLoading || (!connection && isStatusLoading)
  // While an account is being chosen or linked, that step is the page: also for a workspace that already has one.
  const importing = !linkingStep && connection !== null && isFirstImport(connection)
  const hasHeadingFocus = focusOn === 'heading' && connection !== null
  useEffect(() => { if (hasHeadingFocus) headingRef.current?.focus() }, [hasHeadingFocus])
  const description = linkingStep ? null : isPending
    ? <Skeleton aria-hidden="true" className="h-5 w-60" />
    : !connection || importing || repositories.length === 0 ? null
          : total === 0 ? 'No open pull requests.'
            : countsFrom ? `${plural(total, 'open pull request')} as of ${formatAsOf(countsFrom)}.`
              : `${plural(total, 'open pull request')} across ${plural(withOpen, 'repository', 'repositories')}.`
  const canAdd = connection && canConnectGitHub && repositories.length > 0
  const actions = connection && !isPending && !linkingStep && <>
    {syncMenu}
    {canAdd && <Button className="shrink-0 rounded-[var(--radius-control)] px-3.5 max-sm:h-11" disabled={isSyncing || connection.status !== 'active'} onClick={() => setLinkTargetId(connection.id)}>
      <Plus aria-hidden="true" data-icon="inline-start" /><span>Add<span className="max-sm:sr-only"> repositories</span></span>
    </Button>}
  </>

  return <div className="w-full">
    <PageHeading titleRef={headingRef} title="Repository" description={description} actions={actions || (isPending ? <span className="block h-9 sm:h-9" aria-hidden="true" /> : null)} />
    {connection && children}
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>Try again</Button></AlertDescription></Alert>}
    {importing && <ImportNotice connection={connection} count={repositories.length} canManage={canConnectGitHub} onChoose={() => setLinkTargetId(connection.id)} />}
    {isPending
      ? <RepositoryListSkeleton />
      : linkingStep ? linkingStep
      : !connection
        ? <GithubConnectState canManage={canConnectGitHub} isConfigured={configured} isConnecting={isConnecting} failure={failure} takeFocus={focusOn === 'connect'}
            onConnect={(options) => { if (failure) onDismissFailure?.(); void startConnect(options) }} />
        : repositories.length
          ? <Tabs value={view} onValueChange={(next) => setParams((current) => {
              const nextParams = new URLSearchParams(current)
              // Filters belong to the pull request list; the address of the other views stays clean.
              for (const key of ['repo', 'checks', 'author', 'drafts', 'q']) nextParams.delete(key)
              if (next === 'open') nextParams.delete('view'); else nextParams.set('view', String(next))
              return nextParams
            })}>
              <TabsList variant="line" className="mb-4 w-full justify-start border-b">
                <TabsTrigger value="open">Open <span className="ml-1 text-muted-foreground tabular-nums">{total}<span className="sr-only"> pull requests</span></span></TabsTrigger>
                <TabsTrigger value="merged">Merged{mergedCount !== null && <> <span className="ml-1 text-muted-foreground tabular-nums">{mergedCount}<span className="sr-only"> pull {mergedCount === 1 ? 'request' : 'requests'}</span></span></>}</TabsTrigger>
                <TabsTrigger value="repositories">Repositories <span className="ml-1 text-muted-foreground tabular-nums">{repositories.length}</span></TabsTrigger>
              </TabsList>
              <TabsContent value="open">{notice}<AllPullRequests state="open" linkedRepositoryIds={linkedIds} isImporting={isSyncing || isFirstImport(connection)} syncKey={syncKey} /></TabsContent>
              <TabsContent value="merged">{notice}<AllPullRequests state="merged" linkedRepositoryIds={linkedIds} isImporting={isSyncing || isFirstImport(connection)} syncKey={syncKey} /></TabsContent>
              <TabsContent value="repositories"><RepositoryList repositories={repositories} countsFrom={countsFrom} isSyncing={isSyncing} now={now} notice={notice} /></TabsContent>
            </Tabs>
          : importing ? <RepositoryListSkeleton />
          : <>
              {notice}
              <NoRepositories connection={connection} canManage={canConnectGitHub} isSyncing={isSyncing} onAddRepositories={() => setLinkTargetId(connection.id)} />
            </>}

    <LinkRepositoriesDialog connectionId={linkTargetId} onClose={() => setLinkTargetId(null)} />

    <AlertDialog open={Boolean(disconnectTarget)} onOpenChange={(open) => { if (!open && !isDisconnecting) setDisconnectTarget(null) }}>
      {/* The sync menu is gone once disconnected, so hand focus to Connect instead. */}
      <AlertDialogContent finalFocus={() => document.getElementById('connect-github') ?? syncMenuRef.current ?? true}>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect GitHub?</AlertDialogTitle>
          <AlertDialogDescription>{disconnectTarget?.accountLogin} will be disconnected. For its repositories, scan results and findings, security review decisions and their history, and scanner settings are kept, read-only until you connect them again. Imported pull requests and their diffs are deleted; open ones are imported again when you reconnect. Scanner API keys keep working until you revoke them. Your policies and the training samples already collected are kept too. The app stays installed on GitHub until you remove it there.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDisconnecting}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" focusableWhenDisabled className="aria-disabled:opacity-50" disabled={isDisconnecting} onClick={() => void confirmDisconnect()}>{isDisconnecting ? 'Disconnecting…' : 'Disconnect'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

type NoRepositoriesProps = { connection: RepositoryConnection; canManage: boolean; isSyncing: boolean; onAddRepositories: () => void }

function NoRepositories({ connection, canManage, isSyncing, onAddRepositories }: NoRepositoriesProps) {
  if (isSyncing && !connection.repositories.length) return <div role="status" className="flex items-center gap-3 rounded-[var(--radius-surface)] border border-dashed border-[var(--border-default)] p-6 text-muted-foreground">
    <LoaderCircle aria-hidden="true" className="size-5 shrink-0 animate-spin" />Importing repositories and open pull requests from GitHub. This page updates by itself.
  </div>
  // The notice above already explains why nothing could be read.
  if (connection.syncError) return null
  const seesNothing = connection.repositories.length === 0
  return <div className="flex flex-col items-center gap-3 rounded-[var(--radius-surface)] border border-dashed border-[var(--border-default)] px-6 py-9 text-center">
    <p className="max-w-[56ch] text-muted-foreground">{seesNothing
      ? `The GitHub App cannot see any repositories in ${connection.accountLogin} yet. ${canManage ? 'Give it access on GitHub, then use Sync now.' : 'Ask the workspace owner to give it access.'}`
      : canManage ? 'No repositories are linked to this workspace yet. Add one to start importing its pull requests.' : 'No repositories are linked to this workspace yet. Ask the workspace owner to add some.'}</p>
    {canManage && (seesNothing
      ? <Button variant="outline" className="rounded-[var(--radius-control)] max-sm:h-11" nativeButton={false} render={<a role="link" href={connection.manageUrl} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" data-icon="inline-start" />Give access on GitHub</Button>
      : <Button variant="outline" className="rounded-[var(--radius-control)] max-sm:h-11" onClick={onAddRepositories}><Plus aria-hidden="true" data-icon="inline-start" />Add repositories</Button>)}
  </div>
}

/** The account that was just connected, and how far its first import has got. */
function ImportNotice({ connection, count, canManage, onChoose }: { connection: RepositoryConnection; count: number; canManage: boolean; onChoose: () => void }) {
  const isOrganization = connection.accountType === 'Organization'
  return <div className="mb-4 flex flex-col gap-3">
    <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <Avatar name={connection.accountLogin} size={24} shape={isOrganization ? 'workspace' : 'person'} />
      <span className="font-medium [overflow-wrap:anywhere]">{connection.accountLogin}</span>
      <span className="text-muted-foreground">{isOrganization ? 'Organization' : 'Personal account'} · connected just now</span>
    </p>
    <p role="status" className="text-sm text-muted-foreground">
      Importing pull requests from {count ? plural(count, 'repository', 'repositories') : 'your repositories'}. Each one appears here when it’s ready.
      {canManage && count > 0 && <>{' '}<button type="button" className="-my-3 py-3 text-foreground underline underline-offset-2 sm:my-0 sm:py-0" onClick={onChoose}>Choose repositories</button></>}
    </p>
  </div>
}

/** The time, refreshed each minute, so a page left open still notices its data going out of date. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

function plural(count: number, singular: string, pluralForm = `${singular}s`) { return `${count} ${count === 1 ? singular : pluralForm}` }

function message(error: unknown) { return error instanceof Error ? error.message : 'Please try again.' }
