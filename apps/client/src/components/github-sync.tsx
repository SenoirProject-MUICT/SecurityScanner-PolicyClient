import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import dayjs from 'dayjs'
import { Link } from 'react-router'
import { AlertCircle, Check, ChevronDown, Clock, ExternalLink, GitPullRequest, RefreshCw, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuLinkItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
  const { t } = useTranslation('reviews')
  const [open, setOpen] = useState(false)
  const lastSyncedAt = oldestSync(connections)
  const spin = useLoadingIndicator(isSyncing)
  const summary = summarize(connections, lastSyncedAt, problem, isSyncing, t)
  const isStale = problem === 'stale'
  const showQuickSync = canManage && connections.some((connection) => connection.status === 'active' && !isFirstImport(connection))
  const accounts = connections.length === 1 ? connections[0]!.accountLogin : t('github.sync.accountMany', { count: connections.length })
  const tooltipText = isStale
    ? lastSyncedAt
      ? t('github.sync.tooltipLastFullSync', { when: formatRelative(lastSyncedAt), date: formatAsOf(lastSyncedAt) })
      : t('github.sync.tooltipNoFullSync')
    : lastSyncedAt
      ? t('github.sync.tooltipLastFullSyncAccounts', { when: formatRelative(lastSyncedAt), accounts })
      : t('github.sync.notSynced')

  return <>
    <div className="flex items-center gap-1.5">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {/* Keep the tooltip quiet while the menu is open so Escape closes the menu first. */}
        <Tooltip disabled={open}>
          <TooltipTrigger render={<DropdownMenuTrigger render={<Button
            ref={triggerRef}
            variant="outline"
            data-stale={isStale || undefined}
            aria-busy={summary.isBusy || undefined}
            className={cn(
              'rounded-[var(--radius-control)] px-3 font-normal max-sm:size-11 max-sm:px-0',
              isStale
                ? 'border-[var(--warning-border,var(--border-strong))] bg-[var(--warning-surface)] text-[var(--warning-text)] hover:bg-[var(--warning-surface)]/80 hover:text-[var(--warning-text)]'
                : summary.isError
                  ? 'border-destructive/45 text-destructive hover:text-destructive'
                  : 'text-muted-foreground',
            )}
          />} />}>
            <ButtonSpinner active={Boolean(summary.isBusy)} fallback={<summary.icon aria-hidden="true" data-icon="inline-start" />} />
            <span className="max-sm:sr-only">{summary.label}</span>
            <ChevronDown aria-hidden="true" data-icon="inline-end" className="max-sm:hidden" />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" className="max-w-xs">{tooltipText}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-72">
          {connections.map((connection) => <DropdownMenuGroup key={connection.id}>
            <DropdownMenuLabel className="leading-5">
              <span className="block text-sm font-medium text-foreground [overflow-wrap:anywhere]">GitHub · {connection.accountLogin}</span>
              <span className="block">{t(connection.accountType === 'Organization' ? 'github.organization' : 'github.personalAccount')} · {t('github.sync.connected', { when: formatRelative(connection.connectedAt) })}</span>
              <span className="block">{connection.lastSyncedAt ? t('github.sync.lastFullSync', { when: formatRelative(connection.lastSyncedAt) }) : t('github.sync.notSynced')}</span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>)}
          <DropdownMenuSeparator />
          {canManage
            ? <>
                <DropdownMenuItem disabled={isSyncing} className="max-sm:min-h-11" onClick={onSync}><RefreshCw aria-hidden="true" />{t('github.sync.syncNow')}</DropdownMenuItem>
                {connections.map((connection) => <DropdownMenuLinkItem key={connection.id} href={connection.manageUrl} target="_blank" rel="noreferrer" className="max-sm:min-h-11 [overflow-wrap:anywhere]">
                  <ExternalLink aria-hidden="true" />{connections.length === 1 ? t('github.sync.manageAccess') : t('github.sync.manageAccessOther', { login: connection.accountLogin })}
                </DropdownMenuLinkItem>)}
                <DropdownMenuSeparator />
                <DropdownMenuLinkItem closeOnClick className="max-sm:min-h-11" render={<Link to={settingsPath} />}><Settings aria-hidden="true" />{t('github.sync.settings')}</DropdownMenuLinkItem>
              </>
            : <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('github.sync.ownerOnly')}</p>}
        </DropdownMenuContent>
      </DropdownMenu>
      {showQuickSync && <Tooltip>
        <TooltipTrigger render={<Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t('github.sync.syncNow')}
          disabled={isSyncing}
          onClick={onSync}
          className={cn(
            'rounded-[var(--radius-control)] max-sm:size-11',
            isStale && 'border-[var(--warning-border,var(--border-strong))] bg-[var(--warning-surface)] text-[var(--warning-text)] hover:bg-[var(--warning-surface)]/80 hover:text-[var(--warning-text)]',
          )}
        />}>
          <RefreshCw aria-hidden="true" className={cn('size-4', spin && 'motion-safe:animate-spin')} />
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">{isSyncing ? t('github.sync.syncing') : t('github.sync.syncNow')}</TooltipContent>
      </Tooltip>}
    </div>
  </>
}

/** The oldest full sync behind what is on screen; null while any account has none. */
function oldestSync(connections: RepositoryConnection[]) {
  const synced = connections.map((connection) => connection.lastSyncedAt)
  return synced.includes(null) ? null : (synced as string[]).sort()[0] ?? null
}

function summarize(connections: RepositoryConnection[], lastSyncedAt: string | null, problem: ConnectionProblem | null, isSyncing: boolean, t: TFunction<'reviews'>) {
  if (problem === 'failed' || problem === 'suspended') return { icon: GitPullRequest, label: 'GitHub', isError: true }
  const linked = connections.flatMap((connection) => connection.repositories).filter((repository) => repository.isLinked)
  const busy = linked.filter((repository) => repository.syncStatus === 'syncing').length
  if (connections.some(isFirstImport)) return { icon: GitPullRequest, label: t('github.sync.syncingFromGithub'), isBusy: true }
  if (busy) return { icon: GitPullRequest, label: t('github.sync.syncingProgress', { done: linked.length - busy, total: linked.length }), isBusy: true }
  if (isSyncing) return { icon: GitPullRequest, label: t('github.sync.syncing'), isBusy: true }
  const failed = linked.filter((repository) => repository.syncStatus === 'failed').length
  if (failed) return { icon: AlertCircle, label: t(failed === 1 ? 'github.sync.failedOne' : 'github.sync.failedMany', { count: failed }), isError: true }
  if (!lastSyncedAt) return { icon: Clock, label: t('github.sync.notSynced') }
  const when = formatRelative(lastSyncedAt)
  if (problem === 'stale') return { icon: Clock, label: t('github.sync.synced', { when }) }
  return { icon: Check, label: t('github.sync.synced', { when }) }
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
  const { t } = useTranslation('reviews')
  const relative = asOf && !dayjs().isSame(asOf, 'day') ? `, ${formatRelative(asOf)}` : ''
  const counts = asOf ? t('github.sync.noticeCounts', { date: formatAsOf(asOf), relative }) : ''
  const copy = {
    suspended: {
      title: nameAccount ? t('github.sync.noticeSuspendedNamed', { login: connection.accountLogin, counts }) : t('github.sync.noticeSuspendedSelf', { counts }),
      body: t('github.sync.noticeUnsuspend'),
    },
    failed: {
      title: nameAccount ? t('github.sync.noticeFailedNamed', { login: connection.accountLogin, counts }) : t('github.sync.noticeFailedSelf', { counts }),
      body: connection.syncError,
    },
    stale: {
      title: connection.lastSyncedAt ? t('github.sync.noticeStaleTitleWithDate', { duration: durationSince(connection.lastSyncedAt, t) }) : t('github.sync.noticeStaleTitleNoDate'),
      body: asOf ? t('github.sync.noticeStaleBodyWithDate', { date: formatAsOf(asOf) }) : t('github.sync.noticeStaleBodyNoDate'),
    },
  }[problem]
  const isError = problem !== 'stale'
  const Icon = isError ? AlertCircle : Clock
  const tone = isError ? 'text-destructive' : 'text-[var(--warning-text)]'

  return <div role="status" aria-label={t('github.sync.noticeLabel')} className="mb-5 flex flex-wrap items-start gap-3 rounded-xl border bg-card px-3.5 py-3">
    <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', tone)} />
    <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
      <p className={cn('font-medium', tone)}>{copy.title}</p>
      <p className="max-w-[62ch] text-muted-foreground">{copy.body}{canManage ? '' : ` ${t('github.sync.noticeAskOwner')}`}</p>
    </div>
    {canManage && (problem === 'suspended'
      ? <Button variant="outline" size="sm" className="rounded-full max-sm:ml-7 max-sm:h-11" nativeButton={false} render={<a role="link" href={connection.manageUrl} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" data-icon="inline-start" />{t('github.sync.openGithub')}</Button>
      : <Button variant="outline" size="sm" focusableWhenDisabled className="rounded-full aria-disabled:opacity-50 max-sm:ml-7 max-sm:h-11" disabled={isSyncing} aria-busy={isSyncing || undefined} onClick={onSync}>
          <ButtonSpinner active={isSyncing} fallback={<RefreshCw aria-hidden="true" data-icon="inline-start" />} />
          {isSyncing ? t('github.sync.syncing') : problem === 'failed' ? t('github.sync.tryAgain') : t('github.sync.syncNow')}
        </Button>)}
  </div>
}

function durationSince(timestamp: string, t: TFunction<'reviews'>) {
  const minutes = Math.max(1, Math.round((Date.now() - new Date(timestamp).getTime()) / 60_000))
  if (minutes < 60) return t(minutes === 1 ? 'github.sync.durationMinuteOne' : 'github.sync.durationMinuteMany', { count: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t(hours === 1 ? 'github.sync.durationHourOne' : 'github.sync.durationHourMany', { count: hours })
  const days = Math.round(hours / 24)
  return t(days === 1 ? 'github.sync.durationDayOne' : 'github.sync.durationDayMany', { count: days })
}
