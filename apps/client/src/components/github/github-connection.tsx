import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { DisconnectDialog } from '@/components/github/disconnect-dialog'
import { GithubReturnDialog } from '@/components/github/github-return-dialog'
import { useOpenSettings } from '@/components/shell/open-settings'
import { formatMonthDayYear } from '@/libs/format'
import { usePlatformRole } from '@/libs/platform/hooks'
import { safeHttpsUrl } from '@/libs/platform/urls'
import { useGithubAppStatus, useRepositoryConnectionActions, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useCanConnectGithubApp } from '@/libs/workspaces/hooks'
import type { RepositoryConnection } from '@/libs/repositories'
import './github-connection.css'
import '@/components/settings/settings-button.css'

const buttonClass = 'settings-button settings-button-sm'
const connectLabel = (isConnecting: boolean, idle: string, opening: string) => isConnecting
  ? <><LoaderCircle className="app-settings-spin" aria-hidden="true" data-icon="inline-start" />{opening}</>
  : idle

/** Workspace-scoped status and the actions granted by the existing workspace connection rules. */
export function GithubConnection() {
  const { t } = useTranslation('reviews')
  const { status, isLoading: isStatusLoading, error: statusError, refetch } = useGithubAppStatus()
  const connectionQuery = useRepositoryConnections()
  const { canConnect, isLoading: isAccessLoading } = useCanConnectGithubApp()
  const { startConnect, isConnecting } = useConnectGithub()
  const { isPlatformOwner, isLoading: isPlatformRoleLoading } = usePlatformRole(status?.configured === false)
  const openSettings = useOpenSettings()
  const { connections } = connectionQuery
  const { disconnect, isDisconnecting } = useRepositoryConnectionActions()
  // The account stays after closing, so the dialog keeps its words while it fades out.
  const [disconnectTarget, setDisconnectTarget] = useState<RepositoryConnection | null>(null)
  const [isConfirming, setIsConfirming] = useState(false)
  const [hasFailed, setHasFailed] = useState(false)
  const hasDisconnected = useRef(false)

  function askToDisconnect(connection: RepositoryConnection) {
    hasDisconnected.current = false
    setHasFailed(false)
    setDisconnectTarget(connection)
    setIsConfirming(true)
  }

  async function confirmDisconnect() {
    if (!disconnectTarget) return
    setHasFailed(false)
    try {
      await disconnect(disconnectTarget.id)
    } catch {
      setHasFailed(true)
      return
    }
    hasDisconnected.current = true
    setIsConfirming(false)
    toast.success(t('github.connection.disconnectedToast'))
  }

  const unreadable = <>
    <span className="app-settings-status is-danger"><i aria-hidden="true" />{t('github.connection.cantRead')}</span>
    <p className="app-settings-github-description">{statusError || connectionQuery.error || t('github.connection.tryAgainMoment')}</p>
    <div className="app-settings-github-actions"><Button type="button" variant="outline" size="sm" className={`${buttonClass} settings-button-secondary`} onClick={() => void (connectionQuery.error ? connectionQuery.refetch() : refetch())}>{t('github.connection.tryAgain')}</Button></div>
  </>
  const openAppSettings = <div className="app-settings-github-actions">
    <Button type="button" className={`${buttonClass} settings-button-primary app-settings-connect`} onClick={(event) => openSettings('admin-github', event.currentTarget)}>
      {t('github.connection.openAppSettings')}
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
          <p className="app-settings-github-description">{t('github.connection.notSetupServer')}{!isPlatformOwner && ` ${t('github.connection.askPlatformOwnerAdmin')}`}</p>
          {isPlatformOwner && openAppSettings}
        </div>}
      <ul className="gh-accounts" aria-label={t('github.connection.connectedAccounts')}>
        {connections.map((connection) => <AccountLine
          key={connection.id}
          connection={connection}
          manageUrl={safeHttpsUrl(connection.manageUrl) ?? safeHttpsUrl(status?.appUrl)}
          canManage={canConnect}
          onDisconnect={() => askToDisconnect(connection)}
        />)}
      </ul>
      {connections.length > 1 && <p className="gh-note">{t(connections.length === 2 ? 'github.connection.multiBoth' : 'github.connection.multiAll')}</p>}
    </>
  } else if (!status || connectionQuery.error) {
    body = <div className="app-settings-github-copy">{unreadable}</div>
  } else if (!status.configured) {
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">{t('github.connection.notConnected')}</strong>
      {isPlatformOwner
        ? <>
          <p className="app-settings-github-description">{t('github.connection.connectFirst')}</p>
          {openAppSettings}
        </>
        : <p className="app-settings-github-description">{t('github.connection.githubNotSetupYet')}</p>}
    </div>
  } else {
    // The App's own account is never this workspace's: until its owner links one, there is nothing to name.
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">{t('github.connection.notConnected')}</strong>
      {canConnect
        ? <>
          <p className="app-settings-github-description">{t('github.connection.connectOwn')}</p>
          <div className="app-settings-github-actions">
            <Button type="button" data-github-focus className={`${buttonClass} settings-button-primary app-settings-connect`} disabled={isConnecting} onClick={() => void startConnect()}>
              {connectLabel(isConnecting, t('github.connection.connectGithub'), t('github.connection.opening'))}
            </Button>
          </div>
        </>
        : <p className="app-settings-github-description">{t('github.connection.askOwnerConnect')}</p>}
    </div>
  }

  return <>
    {body}
    <GithubReturnDialog headingId="github" canRetry={false} />
    {disconnectTarget && <DisconnectDialog
      open={isConfirming}
      connection={disconnectTarget}
      otherLogins={connections.filter((connection) => connection.id !== disconnectTarget.id).map((connection) => connection.accountLogin)}
      isDisconnecting={isDisconnecting}
      hasFailed={hasFailed}
      onClose={() => setIsConfirming(false)}
      onConfirm={() => void confirmDisconnect()}
      // The button that opened this is gone once disconnected, so hand focus to the next account, or to Connect.
      finalFocus={() => hasDisconnected.current ? document.querySelector<HTMLElement>('[data-github-focus]') ?? true : true}
    />}
  </>
}

type AccountLineProps = { connection: RepositoryConnection; manageUrl: string | null; canManage: boolean; onDisconnect: () => void }

function AccountLine({ connection, manageUrl, canManage, onDisconnect }: AccountLineProps) {
  const { t } = useTranslation('reviews')
  const login = connection.accountLogin
  const linked = connection.repositories.filter((repository) => repository.isLinked).length
  const isSuspended = connection.status === 'suspended'
  const manageLabel = isSuspended ? t('github.connection.unsuspend') : t('github.connection.manage')
  const typeLabel = t(connection.accountType === 'Organization' ? 'github.organization' : 'github.personal')
  const repos = linked === 0 ? t('github.connection.noRepos') : t(linked === 1 ? 'github.connection.repoOne' : 'github.connection.repoMany', { count: linked })

  return <li className="gh-account">
    <Avatar name={login} size={32} shape="workspace" />
    <div className="min-w-0">
      <div className="app-settings-owner">
        <strong data-github-focus tabIndex={-1} className="[overflow-wrap:anywhere]">{login}</strong>
        <span className="sr-only">, </span>
        <span className="app-settings-pill">{typeLabel}</span>
      </div>
      <div className="gh-account-meta">
        <span className={`app-settings-status ${isSuspended ? 'is-warning' : 'is-success'}`}><i aria-hidden="true" />{isSuspended ? t('github.connection.suspended') : t('github.connection.connected')}</span>
        {isSuspended ? ` · ${repos}` : ` ${t('github.connection.connectedSince', { date: formatMonthDayYear(connection.connectedAt) })} · ${repos}`}
      </div>
      {canManage && manageUrl && <a className="gh-account-link" href={manageUrl} target="_blank" rel="noopener noreferrer" aria-label={t('github.connection.manageAria', { action: manageLabel, login })}>{t('github.connection.manageLink', { action: manageLabel })} <ExternalLink aria-hidden="true" /></a>}
    </div>
    {canManage && <Button type="button" variant="outline" size="sm" className={`${buttonClass} settings-button-danger`} aria-label={t('github.connection.disconnectAria', { login })} onClick={onDisconnect}>{t('github.connection.disconnect')}</Button>}
  </li>
}
