import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, ExternalLink, LoaderCircle, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { GithubSyncMenu, GithubSyncNotice } from '@/components/github-sync'
import { LinkRepositoriesDialog } from '@/components/link-repositories-dialog'
import { RepositoryConnectCard } from '@/components/repository-connect-card'
import { RepositoryList } from '@/components/repository-list'
import { formatAsOf } from '@/libs/repositories/format'
import { isFirstImport, useGithubStatus, useRepositoryConnectionActions, useRepositoryConnections } from '@/libs/repositories/hooks'
import { connectionProblem, countsAsOf } from '@/libs/repositories/sync-health'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import type { RepositoryConnection } from '@/libs/repositories'

type RepositoryConnectionsProps = {
  isChoosingAccount?: boolean
  focusConnect?: boolean
  /** What GitHub sent the user back with; shown under the page title. */
  children?: ReactNode
}

export function RepositoryConnections({ isChoosingAccount = false, focusConnect = false, children }: RepositoryConnectionsProps) {
  const { canConnectGitHub, isLoading: isAccessLoading } = useWorkspacePermissions()
  const { connections, isLoading, error } = useRepositoryConnections()
  const { configured, isLoading: isStatusLoading } = useGithubStatus()
  const { sync, syncingConnectionId, disconnect, isDisconnecting } = useRepositoryConnectionActions()
  const { startConnect, isConnecting } = useConnectGithub()
  const [disconnectTarget, setDisconnectTarget] = useState<RepositoryConnection | null>(null)
  const [linkTargetId, setLinkTargetId] = useState<string | null>(null)
  const syncMenuRef = useRef<HTMLButtonElement>(null)
  const now = useNow()
  const connection = isAccessLoading ? null : connections[0] ?? null

  const isSyncing = connection !== null && syncingConnectionId === connection.id
  const repositories = connection?.repositories.filter((repository) => repository.isLinked) ?? []
  const problem = connection ? connectionProblem(connection, now) : null
  const countsFrom = connection && problem ? countsAsOf(connection) : null
  const total = repositories.reduce((sum, repository) => sum + repository.openRequestCount, 0)
  const withOpen = repositories.filter((repository) => repository.openRequestCount > 0).length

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
  const notice = connection && problem && <GithubSyncNotice connection={connection} problem={problem} asOf={repositories.length ? countsFrom : null} canManage={canConnectGitHub} isSyncing={isSyncing} onSync={() => void runSync(connection)} />

  return <div className="mx-auto w-full max-w-[55rem]">
    <header className="mb-4 flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <h1 className="text-2xl font-semibold tracking-tight">Code review</h1>
        {repositories.length > 0 && <>
          <span className="text-[15px] text-muted-foreground tabular-nums">{repositories.length}<span className="sr-only"> {repositories.length === 1 ? 'repository' : 'repositories'}</span></span>
          <p className="text-muted-foreground max-sm:basis-full">
            {total === 0 ? 'No open pull requests' : `${total} open pull ${total === 1 ? 'request' : 'requests'}`}
            {countsFrom ? ` as of ${formatAsOf(countsFrom)}` : total > 0 ? ` in ${withOpen} ${withOpen === 1 ? 'repository' : 'repositories'}` : ''}
          </p>
        </>}
      </div>
      {connection && canConnectGitHub && repositories.length > 0 && <Button className="shrink-0 rounded-full px-3.5 max-sm:h-11" disabled={isSyncing || connection.status !== 'active'} onClick={() => setLinkTargetId(connection.id)}>
        <Plus aria-hidden="true" data-icon="inline-start" /><span>Add<span className="max-sm:sr-only"> repositories</span></span>
      </Button>}
    </header>
    {children}
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    {isLoading || isAccessLoading || (!connection && isStatusLoading)
      ? <Skeleton className="h-48 w-full" aria-label="Loading connections" />
      : !connection
        ? !isChoosingAccount && <RepositoryConnectCard canManage={canConnectGitHub} isConfigured={configured} isConnecting={isConnecting} takeFocus={focusConnect} onConnect={() => void startConnect()} />
        : repositories.length
          ? <RepositoryList repositories={repositories} countsFrom={countsFrom} isSyncing={isSyncing} now={now} syncMenu={syncMenu} notice={notice} />
          : <>
              <div className="mb-4 flex justify-end">{syncMenu}</div>
              {notice}
              <NoRepositories connection={connection} canManage={canConnectGitHub} isSyncing={isSyncing} onAddRepositories={() => setLinkTargetId(connection.id)} />
            </>}

    <LinkRepositoriesDialog connectionId={linkTargetId} onClose={() => setLinkTargetId(null)} />

    <AlertDialog open={Boolean(disconnectTarget)} onOpenChange={(open) => { if (!open && !isDisconnecting) setDisconnectTarget(null) }}>
      {/* The sync menu is gone once disconnected, so hand focus to Connect instead. */}
      <AlertDialogContent finalFocus={() => document.getElementById('connect-github') ?? syncMenuRef.current ?? true}>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect GitHub?</AlertDialogTitle>
          <AlertDialogDescription>{disconnectTarget?.accountLogin} will be disconnected and its imported pull requests removed from the review queue. Your policies are not affected. The app stays installed on GitHub until you remove it there, and you can connect again at any time.</AlertDialogDescription>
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
  if (isFirstImport(connection) || (isSyncing && !connection.repositories.length)) return <div role="status" className="flex items-center gap-3 rounded-xl border border-dashed p-6 text-muted-foreground">
    <LoaderCircle aria-hidden="true" className="size-5 shrink-0 animate-spin" />Importing repositories and open pull requests from GitHub. This page updates by itself.
  </div>
  // The notice above already explains why nothing could be read.
  if (connection.syncError) return null
  const seesNothing = connection.repositories.length === 0
  return <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-9 text-center">
    <p className="max-w-[56ch] text-muted-foreground">{seesNothing
      ? `The GitHub App cannot see any repositories in ${connection.accountLogin} yet. ${canManage ? 'Give it access on GitHub, then use Sync now.' : 'Ask the workspace owner to give it access.'}`
      : canManage ? 'No repositories are linked to this workspace yet. Add one to start importing its pull requests.' : 'No repositories are linked to this workspace yet. Ask the workspace owner to add some.'}</p>
    {canManage && (seesNothing
      ? <Button variant="outline" className="rounded-full" nativeButton={false} render={<a role="link" href={connection.manageUrl} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" data-icon="inline-start" />Give access on GitHub</Button>
      : <Button variant="outline" className="rounded-full" onClick={onAddRepositories}><Plus aria-hidden="true" data-icon="inline-start" />Add repositories</Button>)}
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

function message(error: unknown) { return error instanceof Error ? error.message : 'Please try again.' }
