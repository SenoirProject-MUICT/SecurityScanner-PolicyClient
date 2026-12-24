import { useRef, useState } from 'react'
import { ExternalLink, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { GithubReturnDialog } from '@/components/github/github-return-dialog'
import { useOpenSettings } from '@/components/shell/open-settings'
import { usePlatformRole } from '@/libs/platform/hooks'
import { safeHttpsUrl } from '@/libs/platform/urls'
import { useGithubAppStatus, useRepositoryConnectionActions, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useCanConnectGithubApp } from '@/libs/workspaces/hooks'
import type { RepositoryConnection } from '@/libs/repositories'
import './github-connection.css'

const buttonClass = 'settings-button settings-button-sm'
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const connectLabel = (isConnecting: boolean, idle: string) => isConnecting
  ? <><LoaderCircle className="app-settings-spin" aria-hidden="true" data-icon="inline-start" />Opening GitHub…</>
  : idle

/** Workspace-scoped status and the actions granted by the existing workspace connection rules. */
export function GithubConnection() {
  const { status, isLoading: isStatusLoading, error: statusError, refetch } = useGithubAppStatus()
  const connectionQuery = useRepositoryConnections()
  const { canConnect, isLoading: isAccessLoading } = useCanConnectGithubApp()
  const { startConnect, isConnecting } = useConnectGithub()
  const { isPlatformOwner, isLoading: isPlatformRoleLoading } = usePlatformRole(status?.configured === false)
  const openSettings = useOpenSettings()
  const { connections } = connectionQuery
  const { disconnect, isDisconnecting } = useRepositoryConnectionActions()
  const [disconnectTarget, setDisconnectTarget] = useState<RepositoryConnection | null>(null)
  const hasDisconnected = useRef(false)

  async function confirmDisconnect() {
    if (!disconnectTarget) return
    try {
      await disconnect(disconnectTarget.id)
      hasDisconnected.current = true
      toast.success('GitHub disconnected')
    } catch (cause) { toast.error('Could not disconnect', { description: cause instanceof Error ? cause.message : 'Please try again.' }) }
    setDisconnectTarget(null)
  }

  const unreadable = <>
    <span className="app-settings-status is-danger"><i aria-hidden="true" />Can’t read the GitHub connection</span>
    <p className="app-settings-github-description">{statusError || connectionQuery.error || 'Try again in a moment.'}</p>
    <div className="app-settings-github-actions"><Button type="button" variant="outline" size="sm" className={`${buttonClass} settings-button-secondary`} onClick={() => void (connectionQuery.error ? connectionQuery.refetch() : refetch())}>Try again</Button></div>
  </>
  const openAppSettings = <div className="app-settings-github-actions">
    <Button type="button" className={`${buttonClass} settings-button-primary app-settings-connect`} onClick={(event) => openSettings('admin-github', event.currentTarget)}>
      Open GitHub App settings
    </Button>
  </div>
  const hasAccounts = connections.length > 0

  let body
  if (isAccessLoading || connectionQuery.isLoading || (!hasAccounts && (isStatusLoading || (status?.configured === false && isPlatformRoleLoading)))) {
    body = <div className="gh-account" aria-hidden="true">
      <Skeleton className="settings-skeleton app-settings-skeleton-mark" />
      <div className="app-settings-skeleton-lines">
        <Skeleton className="settings-skeleton app-settings-skeleton-line-lg" />
        <Skeleton className="settings-skeleton app-settings-skeleton-line-sm" />
      </div>
    </div>
  } else if (hasAccounts) {
    // The accounts stay listed whatever the App's state: this is the only place to disconnect them.
    body = <>
      {!isStatusLoading && (!status || connectionQuery.error)
        ? <div className="app-settings-github-copy mb-4">{unreadable}</div>
        : status?.configured === false && <div className="app-settings-github-copy mb-4">
          <p className="app-settings-github-description">GitHub isn’t set up on this server, so these accounts can’t sync.{!isPlatformOwner && ' Ask the platform owner to connect a GitHub App in Administration.'}</p>
          {isPlatformOwner && openAppSettings}
        </div>}
      <ul className="gh-accounts" aria-label="Connected GitHub accounts">
        {connections.map((connection) => <AccountLine
          key={connection.id}
          connection={connection}
          manageUrl={safeHttpsUrl(connection.manageUrl) ?? safeHttpsUrl(status?.appUrl)}
          canManage={canConnect}
          onDisconnect={() => { hasDisconnected.current = false; setDisconnectTarget(connection) }}
        />)}
      </ul>
      {connections.length > 1 && <p className="gh-note">New workspaces use one account. You can keep {connections.length === 2 ? 'both' : 'all'} of these, but once one is disconnected it can’t come back while {connections.length === 2 ? 'the other' : 'another'} is connected.</p>}
    </>
  } else if (!status || connectionQuery.error) {
    body = <div className="app-settings-github-copy">{unreadable}</div>
  } else if (!status.configured) {
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">Not connected</strong>
      {isPlatformOwner
        ? <>
          <p className="app-settings-github-description">Connect a GitHub App for this server first, then install it for this workspace. Your policies work without it.</p>
          {openAppSettings}
        </>
        : <p className="app-settings-github-description">GitHub isn’t set up on this server yet. Ask the platform owner to connect a GitHub App in Administration first. Your policies work without it.</p>}
    </div>
  } else {
    // The App's own account is never this workspace's: until its owner links one, there is nothing to name.
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">Not connected</strong>
      {canConnect
        ? <>
          <p className="app-settings-github-description">Connect your own GitHub account or organization so Zentra can review its pull requests against your policies. Your policies work without it.</p>
          <div className="app-settings-github-actions">
            <Button type="button" data-github-focus className={`${buttonClass} settings-button-primary app-settings-connect`} disabled={isConnecting} onClick={() => void startConnect()}>
              {connectLabel(isConnecting, 'Connect GitHub')}
            </Button>
          </div>
        </>
        : <p className="app-settings-github-description">Ask the workspace owner to connect GitHub. Your policies work without it.</p>}
    </div>
  }

  return <>
    {body}
    <GithubReturnDialog headingId="github" canRetry={false} />
    <AlertDialog open={Boolean(disconnectTarget)} onOpenChange={(open) => { if (!open && !isDisconnecting) setDisconnectTarget(null) }}>
      {/* The button that opened this is gone once disconnected, so hand focus to the next account, or to Connect. */}
      <AlertDialogContent finalFocus={() => hasDisconnected.current ? document.querySelector<HTMLElement>('[data-github-focus]') ?? true : true}>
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
  </>
}

type AccountLineProps = { connection: RepositoryConnection; manageUrl: string | null; canManage: boolean; onDisconnect: () => void }

function AccountLine({ connection, manageUrl, canManage, onDisconnect }: AccountLineProps) {
  const login = connection.accountLogin
  const linked = connection.repositories.filter((repository) => repository.isLinked).length
  const isSuspended = connection.status === 'suspended'
  const manageLabel = isSuspended ? 'Unsuspend' : 'Manage'

  return <li className="gh-account">
    <Avatar name={login} size={32} shape="workspace" />
    <div className="min-w-0">
      <div className="app-settings-owner">
        <strong data-github-focus tabIndex={-1} className="[overflow-wrap:anywhere]">{login}</strong>
        <span className="sr-only">, </span>
        <span className="app-settings-pill">{connection.accountType === 'Organization' ? 'Organization' : 'Personal'}</span>
      </div>
      <div className="gh-account-meta">
        <span className={`app-settings-status ${isSuspended ? 'is-warning' : 'is-success'}`}><i aria-hidden="true" />{isSuspended ? 'Suspended on GitHub' : 'Connected'}</span>
        {isSuspended ? ' · ' : ` since ${dateFormat.format(new Date(connection.connectedAt))} · `}
        {linked === 0 ? 'No repositories linked yet' : `${linked} ${linked === 1 ? 'repository' : 'repositories'}`}
      </div>
      {canManage && manageUrl && <a className="gh-account-link" href={manageUrl} target="_blank" rel="noopener noreferrer" aria-label={`${manageLabel} ${login} on GitHub, opens in a new tab`}>{manageLabel} on GitHub <ExternalLink aria-hidden="true" /></a>}
    </div>
    {canManage && <Button type="button" variant="outline" size="sm" className={`${buttonClass} settings-button-secondary`} aria-label={`Disconnect ${login}…`} onClick={onDisconnect}>Disconnect…</Button>}
  </li>
}
