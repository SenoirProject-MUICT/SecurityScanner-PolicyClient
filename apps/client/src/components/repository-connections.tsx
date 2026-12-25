import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { AlertCircle, ExternalLink, LoaderCircle, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DisconnectedRepositories } from '@/components/disconnected-repositories'
import { AllPullRequests } from '@/components/all-pull-requests'
import { HistoryBack } from '@/components/history-back'
import { GithubSyncMenu, GithubSyncNotice } from '@/components/github-sync'
import { LinkRepositoriesDialog } from '@/components/link-repositories-dialog'
import { GithubConnectState } from '@/components/github/connect-state'
import { Avatar } from '@/components/ui/avatar'
import { MainPage, MainPageHeader } from '@/components/main-page'
import { RepositoryList, RepositoryListSkeleton } from '@/components/repository-list'
import { useDisconnectedRepositories } from '@/libs/disconnected-history/hooks'
import { formatAsOf } from '@/libs/repositories/format'
import { useMergedCount } from '@/libs/repositories/merged-count'
import { isNewlyConnected, useGithubStatus, useRepositoryConnectionActions, useRepositoryConnections } from '@/libs/repositories/hooks'
import { sharedRepositoryNames } from '@/libs/repositories/pull-request-groups'
import { connectionProblem, countsAsOf } from '@/libs/repositories/sync-health'
import type { GithubCallbackReason } from '@/libs/repositories/callback'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useWorkspaceMembers, useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { RepositoryConnection } from '@/libs/repositories'
import { whatCameBack } from '@/libs/disconnected-history/came-back'

type AreaView = 'repositories' | 'open' | 'merged'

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
  const { connections, known, isLoading, error, refetch } = useRepositoryConnections()
  const { configured, isLoading: isStatusLoading } = useGithubStatus()
  const { sync } = useRepositoryConnectionActions()
  const { startConnect, isConnecting } = useConnectGithub()
  const [isSyncing, setIsSyncing] = useState(false)
  const [linkTargetId, setLinkTargetId] = useState<string | null>(null)
  const syncMenuRef = useRef<HTMLButtonElement>(null)
  const now = useNow()
  const accounts = isAccessLoading ? [] : connections
  const isConnected = accounts.length > 0
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const [params, setParams] = useSearchParams()
  const paramView = params.get('view')
  const kept = useDisconnectedRepositories()
  const hasKept = kept.repositories.length > 0
  // A failed refresh keeps the list on screen, so this is only for having nothing to show.
  const keptFailed = Boolean(kept.error) && !hasKept
  // With nothing disconnected, the same address shows the live list.
  const showKept = params.get('show') === 'disconnected' && (hasKept || kept.isLoading || keptFailed)
  const hasPullRequestFilter = ['repo', 'checks', 'author', 'drafts', 'q'].some((key) => params.has(key))
  const view: AreaView = paramView === 'open' || paramView === 'merged' || paramView === 'repositories'
    ? paramView
    : showKept || !hasPullRequestFilter
      ? 'repositories'
      : 'open'

  const repositories = accounts.flatMap((account) => account.repositories).filter((repository) => repository.isLinked)
  const problems = accounts.map((account) => ({ account, problem: connectionProblem(account, now) }))
  const problem = (['suspended', 'failed', 'stale'] as const).find((kind) => problems.some((item) => item.problem === kind)) ?? null
  const oldAccounts = problems.filter((item) => item.problem && countsAsOf(item.account)).map((item) => item.account)
  const countsFrom = oldAccounts.map((account) => countsAsOf(account)!).sort()[0] ?? null
  const oldIds = new Set(oldAccounts.flatMap((account) => account.repositories.map((repository) => repository.id)))
  const total = repositories.reduce((sum, repository) => sum + repository.openRequestCount, 0)
  const linkedIds = repositories.map((repository) => repository.id)
  const sharedNames = sharedRepositoryNames(repositories)
  const syncKey = repositories.map((repository) => `${repository.id}:${repository.syncStatus}:${repository.lastSyncedAt}:${repository.openRequestCount}`).join('|')
  const withOpen = repositories.filter((repository) => repository.openRequestCount > 0).length
  const mergedCount = useMergedCount(accounts.map((account) => account.id), syncKey, repositories.length > 0)
  const importingAccount = accounts.find(isNewlyConnected)
  const cameBack = whatCameBack(importingAccount, kept.repositories)
  const isImporting = isSyncing || Boolean(importingAccount)

  /** `skipped` are accounts left out because they are still suspended, so success is never claimed for them. */
  async function runSync(targets: RepositoryConnection[], skipped: RepositoryConnection[] = []) {
    setIsSyncing(true)
    const results = await Promise.allSettled(targets.map((target) => sync(target.id)))
    setIsSyncing(false)
    const errors = results.flatMap((result, index) => result.status === 'rejected'
      ? [accounts.length > 1 ? `${targets[index]!.accountLogin}: ${message(result.reason)}` : message(result.reason)]
      : result.value.syncError ? [result.value.syncError] : [])
    const failed = results.flatMap((result) => result.status === 'fulfilled' ? result.value.repositories : []).filter((repository) => repository.syncStatus === 'failed').length
    const notSynced = skipped.map((account) => `${account.accountLogin} is suspended on GitHub and was not synced.`)
    if (errors.length) toast.error('Could not sync', { description: [...errors, ...notSynced].join(' ') })
    else if (failed) toast.warning('Sync finished with errors', { description: [`${failed} ${failed === 1 ? 'repository' : 'repositories'} could not be synced.`, ...notSynced].join(' ') })
    else if (notSynced.length) toast.warning('Not every account was synced', { description: notSynced.join(' ') })
    else toast.success('Sync complete')
    // The notice and its button go away after a good sync; keep keyboard users where the sync controls are.
    requestAnimationFrame(() => { if (document.activeElement === document.body) syncMenuRef.current?.focus() })
  }

  // The rows on screen can be old: an account unsuspended on GitHub still reads "suspended" here, so read them again first.
  async function syncAll() {
    setIsSyncing(true)
    const fresh = await refetch()
    const rows = fresh.data ?? []
    if (fresh.isError || !rows.length) {
      setIsSyncing(false)
      if (fresh.isError) toast.error('Could not sync', { description: message(fresh.error) })
      return
    }
    // A suspended account cannot be read, so it is left out unless there is nothing else to try.
    const active = rows.filter((account) => account.status === 'active')
    await runSync(active.length ? active : rows, active.length ? rows.filter((account) => account.status !== 'active') : [])
  }

  const syncMenu = isConnected && <GithubSyncMenu connections={accounts} problem={problem} canManage={canConnectGitHub} isSyncing={isSyncing} triggerRef={syncMenuRef} onSync={() => void syncAll()} settingsPath={withWorkspaceId('/workspace-management?section=integrations', workspaceId)} />
  const notices = problems.flatMap(({ account, problem }) => problem === 'failed' || problem === 'suspended'
    ? [<GithubSyncNotice key={account.id} connection={account} problem={problem} nameAccount={accounts.length > 1} asOf={account.repositories.some((repository) => repository.isLinked) ? countsAsOf(account) : null} canManage={canConnectGitHub} isSyncing={isSyncing} onSync={() => void runSync([account])} />]
    : [])
  const notice = notices.length ? <>{notices}</> : null

  const isPending = isLoading || isAccessLoading || (!isConnected && (isStatusLoading || kept.isLoading))
  // While an account is being chosen or linked, that step is the page: also for a workspace that already has one.
  const importing = !linkingStep && Boolean(importingAccount)
  const hasHeadingFocus = focusOn === 'heading' && isConnected
  useEffect(() => { if (hasHeadingFocus) headingRef.current?.focus() }, [hasHeadingFocus])
  // With nothing connected, what was kept is the page.
  const onlyKept = !isPending && !linkingStep && !isConnected && (hasKept || keptFailed)
  const connectButtonRef = useRef<HTMLButtonElement>(null)
  const hasConnectFocus = focusOn === 'connect' && onlyKept
  useEffect(() => { if (hasConnectFocus) connectButtonRef.current?.focus() }, [hasConnectFocus])
  const description = linkingStep ? null : isPending
    ? <Skeleton aria-hidden="true" className="h-5 w-60" />
    : onlyKept && hasKept && known ? <DisconnectedSummary login={kept.repositories[0]!.account_login} canConnect={canConnectGitHub} isConfigured={configured} />
    : !isConnected || importing || repositories.length === 0 ? null
          : total === 0 ? 'No open pull requests.'
            : countsFrom ? `${plural(total, 'open pull request')} as of ${formatAsOf(countsFrom)}.`
              : `${plural(total, 'open pull request')} across ${plural(withOpen, 'repository', 'repositories')}.`
  const canAdd = isConnected && canConnectGitHub && repositories.length > 0
  const actions = isConnected && !isPending && !linkingStep && <>
    {syncMenu}
    {canAdd && <AddRepositories accounts={accounts} disabled={isSyncing} className="shrink-0 rounded-[var(--radius-control)] px-3.5 max-sm:h-11" onChoose={setLinkTargetId}>
      <Plus aria-hidden="true" data-icon="inline-start" /><span>Add<span className="max-sm:sr-only"> repositories</span></span>
    </AddRepositories>}
  </>
  const connect = onlyKept && known && canConnectGitHub && configured && <Button ref={connectButtonRef} className="shrink-0 rounded-[var(--radius-control)] px-3.5 max-sm:h-11" disabled={isConnecting} onClick={() => { if (failure) onDismissFailure?.(); void startConnect() }}>
    {isConnecting ? <><LoaderCircle aria-hidden="true" data-icon="inline-start" className="animate-spin" />Opening GitHub…</> : 'Connect GitHub'}
  </Button>

  function showRepositories(show: string) {
    setParams((current) => {
      const next = new URLSearchParams(current)
      next.set('view', 'repositories')
      if (show === 'disconnected') next.set('show', show); else next.delete('show')
      return next
    })
  }
  const keptSwitch = (hasKept || showKept) && <ToggleGroup aria-label="Which repositories" spacing={0} value={[showKept ? 'disconnected' : 'connected']} onValueChange={(next) => { if (next[0]) showRepositories(String(next[0])) }} className="w-full rounded-[var(--radius-control)] border border-[var(--border-default)] p-0.5 sm:w-fit">
    {[{ value: 'connected', label: 'Connected', count: repositories.length }, { value: 'disconnected', label: 'Disconnected', count: hasKept ? kept.repositories.length : null }].map((option) => <ToggleGroupItem key={option.value} value={option.value} className="h-11 flex-1 rounded-[var(--radius-item)] px-3 aria-pressed:bg-[var(--surface-selected)] sm:h-8 sm:flex-none">
      {option.label}{option.count !== null && <span className="ml-1.5 text-muted-foreground tabular-nums">{option.count}</span>}
    </ToggleGroupItem>)}
  </ToggleGroup>
  const keptList = (leading: ReactNode) => <DisconnectedRepositories repositories={kept.repositories} isLoading={kept.isLoading} isError={keptFailed} onRetry={() => void kept.refetch()} leading={leading} hasConnected={isConnected} />

  return <MainPage>
    <MainPageHeader titleRef={headingRef} title="Repository" description={description} actions={actions || connect} />
    {(isConnected || onlyKept) && children}
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>Try again</Button></AlertDescription></Alert>}
    {importing && importingAccount && <ImportNotice connection={importingAccount} count={importingAccount.repositories.filter((repository) => repository.isLinked).length} canManage={canConnectGitHub} onChoose={() => setLinkTargetId(importingAccount.id)}>
      {cameBack && <HistoryBack back={cameBack} manageUrl={canConnectGitHub ? importingAccount.manageUrl : null} workspaceId={workspaceId} />}
    </ImportNotice>}
    {isPending
      ? <RepositoryListSkeleton />
      : linkingStep ? linkingStep
      : onlyKept
        ? keptList(<h2 className="text-[length:var(--type-md)] font-medium">Kept history {hasKept && <span className="ml-1 font-normal text-muted-foreground tabular-nums">{kept.repositories.length}</span>}</h2>)
      : !isConnected
        ? <GithubConnectState canManage={canConnectGitHub} isConfigured={configured} isConnecting={isConnecting} failure={failure} takeFocus={focusOn === 'connect'}
            onConnect={(options) => { if (failure) onDismissFailure?.(); void startConnect(options) }} />
        : repositories.length
          ? <Tabs value={view} onValueChange={(next) => setParams((current) => {
              const nextParams = new URLSearchParams(current)
              // Filters belong to the pull request list; the address of the other views stays clean.
              for (const key of ['repo', 'checks', 'author', 'drafts', 'q', 'show']) nextParams.delete(key)
              if (next === 'repositories') nextParams.delete('view'); else nextParams.set('view', String(next))
              return nextParams
            })}>
              <TabsList variant="line" className="mb-4 w-full justify-start border-b">
                <TabsTrigger value="repositories">Repositories <span className="ml-1 text-muted-foreground tabular-nums">{repositories.length}</span></TabsTrigger>
                <TabsTrigger value="open">Open <span className="ml-1 text-muted-foreground tabular-nums">{total}<span className="sr-only"> pull requests</span></span></TabsTrigger>
                <TabsTrigger value="merged">Merged{mergedCount !== null && <> <span className="ml-1 text-muted-foreground tabular-nums">{mergedCount}<span className="sr-only"> pull {mergedCount === 1 ? 'request' : 'requests'}</span></span></>}</TabsTrigger>
              </TabsList>
              <TabsContent value="repositories">
                {showKept ? keptList(keptSwitch) : <>
                  {keptSwitch && <div className="mb-4">{keptSwitch}</div>}
                  <RepositoryList repositories={repositories} returnedScans={cameBack?.scansByRepository} oldIds={oldIds} isSyncing={isSyncing} now={now} notice={notice} />
                </>}
              </TabsContent>
              <TabsContent value="open">{notice}<AllPullRequests state="open" linkedRepositoryIds={linkedIds} isImporting={isImporting} syncKey={syncKey} sharedNames={sharedNames} /></TabsContent>
              <TabsContent value="merged">{notice}<AllPullRequests state="merged" linkedRepositoryIds={linkedIds} isImporting={isImporting} syncKey={syncKey} sharedNames={sharedNames} /></TabsContent>
            </Tabs>
          : importing ? <RepositoryListSkeleton />
          : showKept ? keptList(keptSwitch)
          : <>
              {keptSwitch && <div className="mb-4">{keptSwitch}</div>}
              {notice}
              <NoRepositories accounts={accounts} canManage={canConnectGitHub} isSyncing={isSyncing} onChoose={setLinkTargetId} />
            </>}

    <LinkRepositoriesDialog connectionId={linkTargetId} onClose={() => setLinkTargetId(null)} />
  </MainPage>
}

/** Why the page is only history, and who can bring the repositories back. */
function DisconnectedSummary({ login, canConnect, isConfigured }: { login: string | null; canConnect: boolean; isConfigured: boolean }) {
  const { members } = useWorkspaceMembers()
  const owner = members.find((member) => member.role === 'owner')?.name
  const next = !canConnect
    ? `Ask ${owner ? `${owner}, the workspace owner,` : 'the workspace owner'} to connect it again.`
    : isConfigured ? 'Connect it again and its repositories come back with this history.' : 'GitHub isn’t set up on this server, so it can’t be connected again yet.'
  return <>{login ?? 'GitHub'} is disconnected. {next}</>
}

type AddRepositoriesProps = { accounts: RepositoryConnection[]; disabled?: boolean; variant?: 'default' | 'outline'; className?: string; children: ReactNode; onChoose: (connectionId: string) => void }

/** Repositories are chosen one account at a time, so with several the button asks which first. */
function AddRepositories({ accounts, disabled = false, variant = 'default', className, children, onChoose }: AddRepositoriesProps) {
  const only = accounts.length === 1 ? accounts[0]! : null
  if (only) return <Button variant={variant} className={className} disabled={disabled || only.status !== 'active'} onClick={() => onChoose(only.id)}>{children}</Button>
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant={variant} className={className} disabled={disabled} />}>{children}</DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {accounts.map((account) => <DropdownMenuItem key={account.id} disabled={account.status !== 'active'} className="max-sm:min-h-11 [overflow-wrap:anywhere]" onClick={() => onChoose(account.id)}>{account.accountLogin}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}

type NoRepositoriesProps = { accounts: RepositoryConnection[]; canManage: boolean; isSyncing: boolean; onChoose: (connectionId: string) => void }

function NoRepositories({ accounts, canManage, isSyncing, onChoose }: NoRepositoriesProps) {
  if (isSyncing && accounts.every((account) => !account.repositories.length)) return <div role="status" className="flex items-center gap-3 rounded-[var(--radius-surface)] border border-dashed border-[var(--border-default)] p-6 text-muted-foreground">
    <LoaderCircle aria-hidden="true" className="size-5 shrink-0 animate-spin" />Importing repositories and open pull requests from GitHub. This page updates by itself.
  </div>
  // The notices above already explain why nothing could be read.
  if (accounts.every((account) => account.syncError)) return null
  const seesNothing = accounts.every((account) => account.repositories.length === 0)
  const logins = accounts.map((account) => account.accountLogin).join(' or ')
  return <div className="flex flex-col items-center gap-3 rounded-[var(--radius-surface)] border border-dashed border-[var(--border-default)] px-6 py-9 text-center">
    <p className="max-w-[56ch] text-muted-foreground">{seesNothing
      ? `The GitHub App cannot see any repositories in ${logins} yet. ${canManage ? 'Give it access on GitHub, then use Sync now.' : 'Ask the workspace owner to give it access.'}`
      : canManage ? 'No repositories are linked to this workspace yet. Add one to start importing its pull requests.' : 'No repositories are linked to this workspace yet. Ask the workspace owner to add some.'}</p>
    {canManage && (seesNothing
      ? accounts.map((account) => <Button key={account.id} variant="outline" className="rounded-[var(--radius-control)] max-sm:h-11" nativeButton={false} render={<a role="link" href={account.manageUrl} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" data-icon="inline-start" />{accounts.length === 1 ? 'Give access on GitHub' : `Give access for ${account.accountLogin}`}</Button>)
      : <AddRepositories accounts={accounts} variant="outline" className="rounded-[var(--radius-control)] max-sm:h-11" onChoose={onChoose}><Plus aria-hidden="true" data-icon="inline-start" />Add repositories</AddRepositories>)}
  </div>
}

/** The account that was just connected, and how far its first import has got. */
function ImportNotice({ connection, count, canManage, onChoose, children }: { connection: RepositoryConnection; count: number; canManage: boolean; onChoose: () => void; children: ReactNode }) {
  const isOrganization = connection.accountType === 'Organization'
  return <div className="mb-4 flex flex-col gap-3">
    <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <Avatar name={connection.accountLogin} size={24} shape={isOrganization ? 'workspace' : 'person'} />
      <span className="font-medium [overflow-wrap:anywhere]">{connection.accountLogin}</span>
      <span className="text-muted-foreground">{isOrganization ? 'Organization' : 'Personal account'} · connected just now</span>
    </p>
    {/* One polite region that is there from the start, so what came back is read when it arrives. */}
    <div role="status" className="max-w-[72ch] text-sm text-muted-foreground">
      {children}
      <p>
        Importing pull requests from {count ? plural(count, 'repository', 'repositories') : 'your repositories'}. Each one appears here when it’s ready.
        {canManage && count > 0 && <>{' '}<button type="button" className="-my-3 py-3 text-foreground underline underline-offset-2 sm:my-0 sm:py-0" onClick={onChoose}>Choose repositories</button></>}
      </p>
    </div>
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
