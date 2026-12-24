import { useState, type Ref } from 'react'
import dayjs from 'dayjs'
import { Link } from 'react-router'
import { AlertCircle, Check, ChevronDown, Clock, ExternalLink, GitPullRequest, LoaderCircle, RefreshCw, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuLinkItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { formatAsOf, formatRelative } from '@/libs/repositories/format'
import { isFirstImport } from '@/libs/repositories/hooks'
import type { ConnectionProblem } from '@/libs/repositories/sync-health'
import type { RepositoryConnection } from '@/libs/repositories'
import { cn } from '@/libs/utils'

type SyncMenuProps = {
  /** Every connected account; the menu speaks for all of them. */
  connections: RepositoryConnection[]
  /** The worst of their problems: an amber status chip when stale, or destructive menu trigger on failure/suspension. */
  problem: ConnectionProblem | null
  canManage: boolean
  isSyncing: boolean
  triggerRef: Ref<HTMLButtonElement>
  onSync: () => void
  /** Where accounts are disconnected. */
  settingsPath: string
}

export function GithubSyncMenu({ connections, problem, canManage, isSyncing, triggerRef, onSync, settingsPath }: SyncMenuProps) {
  const [open, setOpen] = useState(false)
  const lastSyncedAt = oldestSync(connections)
  const summary = summarize(connections, lastSyncedAt, problem, isSyncing)
  const isStale = problem === 'stale'
  const showQuickSync = canManage && connections.some((connection) => connection.status === 'active' && !isFirstImport(connection))
  const accounts = connections.length === 1 ? connections[0]!.accountLogin : `${connections.length} accounts`
  const tooltipText = isStale
    ? lastSyncedAt
      ? `Last full sync ${formatRelative(lastSyncedAt)} (${formatAsOf(lastSyncedAt)}). Pull requests opened or closed since then may be missing.`
      : 'No full sync yet. Pull requests may be missing.'
    : lastSyncedAt
      ? `Last full sync ${formatRelative(lastSyncedAt)} · ${accounts}`
      : 'Not synced yet'

  return <TooltipProvider>
    <div className="flex items-center gap-1.5">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {/* Keep the tooltip quiet while the menu is open so Escape closes the menu first. */}
        <Tooltip disabled={open}>
          <TooltipTrigger render={<DropdownMenuTrigger render={<Button
            ref={triggerRef}
            variant="outline"
            data-stale={isStale || undefined}
            className={cn(
              'rounded-[var(--radius-control)] px-3 font-normal max-sm:size-11 max-sm:px-0',
              isStale
                ? 'border-[var(--warning-border,var(--border-strong))] bg-[var(--warning-surface)] text-[var(--warning-text)] hover:bg-[var(--warning-surface)]/80 hover:text-[var(--warning-text)]'
                : summary.isError
                  ? 'border-destructive/45 text-destructive hover:text-destructive'
                  : 'text-muted-foreground',
            )}
          />} />}>
            <summary.icon aria-hidden="true" data-icon="inline-start" className={summary.isBusy ? 'animate-spin motion-reduce:animate-none' : undefined} />
            <span className="max-sm:sr-only">{summary.label}</span>
            <ChevronDown aria-hidden="true" data-icon="inline-end" className="max-sm:hidden" />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" className="max-w-xs">{tooltipText}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-72">
          {connections.map((connection) => <DropdownMenuGroup key={connection.id}>
            <DropdownMenuLabel className="leading-5">
              <span className="block text-sm font-medium text-foreground [overflow-wrap:anywhere]">GitHub · {connection.accountLogin}</span>
              <span className="block">{connection.accountType === 'Organization' ? 'Organization' : 'Personal account'} · connected {formatRelative(connection.connectedAt)}</span>
              <span className="block">{connection.lastSyncedAt ? `Last full sync ${formatRelative(connection.lastSyncedAt)}` : 'Not synced yet'}</span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>)}
          <DropdownMenuSeparator />
          {canManage
            ? <>
                <DropdownMenuItem disabled={isSyncing} className="max-sm:min-h-11" onClick={onSync}><RefreshCw aria-hidden="true" />Sync now</DropdownMenuItem>
                {connections.map((connection) => <DropdownMenuLinkItem key={connection.id} href={connection.manageUrl} target="_blank" rel="noreferrer" className="max-sm:min-h-11 [overflow-wrap:anywhere]">
                  <ExternalLink aria-hidden="true" />{connections.length === 1 ? 'Manage access on GitHub' : `Manage ${connection.accountLogin} on GitHub`}
                </DropdownMenuLinkItem>)}
                <DropdownMenuSeparator />
                <DropdownMenuLinkItem closeOnClick className="max-sm:min-h-11" render={<Link to={settingsPath} />}><Settings aria-hidden="true" />GitHub settings</DropdownMenuLinkItem>
              </>
            : <p className="px-2 py-1.5 text-xs text-muted-foreground">Only the workspace owner can connect, sync, or disconnect GitHub.</p>}
        </DropdownMenuContent>
      </DropdownMenu>
      {showQuickSync && <Tooltip>
        <TooltipTrigger render={<Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Sync now"
          disabled={isSyncing}
          onClick={onSync}
          className={cn(
            'rounded-[var(--radius-control)] max-sm:size-11',
            isStale && 'border-[var(--warning-border,var(--border-strong))] bg-[var(--warning-surface)] text-[var(--warning-text)] hover:bg-[var(--warning-surface)]/80 hover:text-[var(--warning-text)]',
          )}
        />}>
          <RefreshCw aria-hidden="true" className={cn('size-4', isSyncing && 'animate-spin motion-reduce:animate-none')} />
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">{isSyncing ? 'Syncing…' : 'Sync now'}</TooltipContent>
      </Tooltip>}
    </div>
  </TooltipProvider>
}

/** The oldest full sync behind what is on screen; null while any account has none. */
function oldestSync(connections: RepositoryConnection[]) {
  const synced = connections.map((connection) => connection.lastSyncedAt)
  return synced.includes(null) ? null : (synced as string[]).sort()[0] ?? null
}

function summarize(connections: RepositoryConnection[], lastSyncedAt: string | null, problem: ConnectionProblem | null, isSyncing: boolean) {
  if (problem === 'failed' || problem === 'suspended') return { icon: GitPullRequest, label: 'GitHub', isError: true }
  const linked = connections.flatMap((connection) => connection.repositories).filter((repository) => repository.isLinked)
  const busy = linked.filter((repository) => repository.syncStatus === 'syncing').length
  if (connections.some(isFirstImport)) return { icon: LoaderCircle, label: 'Syncing from GitHub…', isBusy: true }
  if (busy) return { icon: LoaderCircle, label: `Syncing · ${linked.length - busy} of ${linked.length} done`, isBusy: true }
  if (isSyncing) return { icon: LoaderCircle, label: 'Syncing…', isBusy: true }
  const failed = linked.filter((repository) => repository.syncStatus === 'failed').length
  if (failed) return { icon: AlertCircle, label: `${failed} ${failed === 1 ? 'repository' : 'repositories'} failed to sync`, isError: true }
  if (!lastSyncedAt) return { icon: Clock, label: 'Not synced yet' }
  if (problem === 'stale') return { icon: Clock, label: `Synced ${formatRelative(lastSyncedAt)}` }
  return { icon: Check, label: `Synced ${formatRelative(lastSyncedAt)}` }
}

type SyncNoticeProps = {
  connection: RepositoryConnection
  problem: ConnectionProblem
  /** Say which account this is about: there is more than one. */
  nameAccount: boolean
  /** The date of the counts on screen; null when there are none to date. */
  asOf: string | null
  canManage: boolean
  isSyncing: boolean
  onSync: () => void
}

/** The one place the page says that GitHub data as a whole failed or is suspended. */
export function GithubSyncNotice({ connection, problem, nameAccount, asOf, canManage, isSyncing, onSync }: SyncNoticeProps) {
  const counts = asOf ? ` These counts are from ${formatAsOf(asOf)}${dayjs().isSame(asOf, 'day') ? '' : `, ${formatRelative(asOf)}`}.` : ''
  const copy = {
    suspended: { title: `GitHub suspended ${nameAccount ? connection.accountLogin : 'this installation'}.${counts}`, body: 'Unsuspend it on GitHub, then sync.' },
    failed: { title: `Sync failed${nameAccount ? ` for ${connection.accountLogin}` : ''}.${counts}`, body: connection.syncError },
    stale: {
      title: connection.lastSyncedAt ? `No full sync for ${dayjs(connection.lastSyncedAt).fromNow(true)}.` : 'No full sync yet.',
      body: `Pull requests opened or closed since ${asOf ? formatAsOf(asOf) : 'then'} may be missing.`,
    },
  }[problem]
  const isError = problem !== 'stale'
  const Icon = isError ? AlertCircle : Clock
  const tone = isError ? 'text-destructive' : 'text-[var(--warning-text)]'

  return <div role="status" aria-label="Sync problem" className="mb-5 flex flex-wrap items-start gap-3 rounded-xl border bg-card px-3.5 py-3">
    <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', tone)} />
    <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
      <p className={cn('font-medium', tone)}>{copy.title}</p>
      <p className="max-w-[62ch] text-muted-foreground">{copy.body}{canManage ? '' : ' Ask the workspace owner to sync.'}</p>
    </div>
    {canManage && (problem === 'suspended'
      ? <Button variant="outline" size="sm" className="rounded-full max-sm:ml-7 max-sm:h-11" nativeButton={false} render={<a role="link" href={connection.manageUrl} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" data-icon="inline-start" />Open GitHub</Button>
      : <Button variant="outline" size="sm" focusableWhenDisabled className="rounded-full aria-disabled:opacity-50 max-sm:ml-7 max-sm:h-11" disabled={isSyncing} onClick={onSync}>
          {isSyncing ? <LoaderCircle aria-hidden="true" className="animate-spin" data-icon="inline-start" /> : <RefreshCw aria-hidden="true" data-icon="inline-start" />}
          {isSyncing ? 'Syncing…' : problem === 'failed' ? 'Try again' : 'Sync now'}
        </Button>)}
  </div>
}
