import { Link } from 'react-router'
import { ExternalLink, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { GithubReturnDialog } from '@/components/github/github-return-dialog'
import { GithubIcon } from '@/components/github-icon'
import { useOpenSettings } from '@/components/shell/open-settings'
import { usePlatformRole } from '@/libs/platform/hooks'
import { safeHttpsUrl } from '@/libs/platform/urls'
import { useGithubAppStatus, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useCanConnectGithubApp } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './github-connection.css'

const buttonClass = 'settings-button settings-button-sm'
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const connectLabel = (isConnecting: boolean, idle: string) => isConnecting
  ? <><LoaderCircle className="app-settings-spin" aria-hidden="true" data-icon="inline-start" />Opening GitHub…</>
  : idle

/** Workspace-scoped status and the actions granted by the existing workspace connection rules. */
export function GithubConnection() {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { status, isLoading: isStatusLoading, error: statusError, refetch } = useGithubAppStatus()
  const connectionQuery = useRepositoryConnections()
  const { canConnect, isLoading: isAccessLoading } = useCanConnectGithubApp()
  const { startConnect, isConnecting } = useConnectGithub()
  const { isPlatformOwner, isLoading: isPlatformRoleLoading } = usePlatformRole(status?.configured === false)
  const openSettings = useOpenSettings()
  const connection = connectionQuery.connections[0] ?? null
  const linkedCount = connection?.repositories.filter((repository) => repository.isLinked).length ?? 0

  let body
  if (isStatusLoading || isAccessLoading || connectionQuery.isLoading || (status?.configured === false && isPlatformRoleLoading)) {
    body = <div className="app-settings-github-skeleton" aria-hidden="true">
      <div className="app-settings-skeleton-lines">
        <Skeleton className="settings-skeleton app-settings-skeleton-line-lg" />
        <Skeleton className="settings-skeleton app-settings-skeleton-line-sm" />
        <Skeleton className="settings-skeleton app-settings-skeleton-button" />
      </div>
    </div>
  } else if (!status || connectionQuery.error) {
    body = <div className="app-settings-github-copy">
      <span className="app-settings-status is-danger"><i aria-hidden="true" />Can’t read the GitHub connection</span>
      <p className="app-settings-github-description">{statusError || connectionQuery.error || 'Try again in a moment.'}</p>
      <div className="app-settings-github-actions"><Button type="button" variant="outline" size="sm" className={`${buttonClass} settings-button-secondary`} onClick={() => void (connectionQuery.error ? connectionQuery.refetch() : refetch())}>Try again</Button></div>
    </div>
  } else if (!status.configured) {
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">Not connected</strong>
      {isPlatformOwner
        ? <>
          <p className="app-settings-github-description">Connect a GitHub App for this server first, then install it for this workspace. Your policies work without it.</p>
          <div className="app-settings-github-actions">
            <Button
              type="button"
              className={`${buttonClass} settings-button-primary app-settings-connect`}
              onClick={(event) => openSettings('admin-github', event.currentTarget)}
            >
              Open GitHub App settings
            </Button>
          </div>
        </>
        : <p className="app-settings-github-description">GitHub isn’t set up on this server yet. Ask the platform owner to connect a GitHub App in Administration first. Your policies work without it.</p>}
    </div>
  } else if (!(status.installation.connected && connection !== null) && status.source === 'server_settings') {
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">Not connected</strong>
      {canConnect
        ? <>
          <p className="app-settings-github-description">Connect a GitHub account or organization so Zentra can review its pull requests against your policies. Your policies work without it.</p>
          <div className="app-settings-github-actions">
            <Button type="button" className={`${buttonClass} settings-button-primary app-settings-connect`} disabled={isConnecting} onClick={() => void startConnect()}>
              {connectLabel(isConnecting, 'Connect GitHub')}
            </Button>
          </div>
        </>
        : <p className="app-settings-github-description">Ask the workspace owner to connect GitHub. Your policies work without it.</p>}
    </div>
  } else {
    const linked = status.installation.connected && connection !== null
    const login = connection?.accountLogin ?? status.target?.login ?? status.appSlug ?? 'GitHub'
    const isOrganization = connection ? connection.accountType === 'Organization' : status.target?.type === 'organization'
    const manageUrl = safeHttpsUrl(connection?.manageUrl) ?? safeHttpsUrl(status.appUrl)
    body = <div className="app-settings-github">
      <span className="app-settings-github-mark" aria-hidden="true"><GithubIcon /></span>
      <div className="app-settings-github-body">
        <div className="app-settings-owner">
          <strong>{login}</strong>
          <span className="sr-only">, </span>
          <span className="app-settings-pill">{isOrganization ? 'Organization' : 'Personal'}</span>
        </div>
        {linked
          ? <span className="app-settings-status is-success"><i aria-hidden="true" />Connected</span>
          : <span className="app-settings-status is-warning"><i aria-hidden="true" />Setup not finished</span>}
        {!linked && <p className="app-settings-github-description">{canConnect ? 'The Zentra GitHub app exists but isn’t installed for this workspace yet.' : 'The Zentra GitHub app exists but isn’t installed for this workspace yet. Ask the workspace owner to finish connecting it.'}</p>}
        <dl className="app-settings-kv">
          <dt>GitHub App</dt><dd>{status.appName ?? status.appSlug ?? 'Set by server settings'}</dd>
          {connection && <><dt>Connected on</dt><dd>{dateFormat.format(new Date(connection.connectedAt))}</dd></>}
          <dt>Repositories</dt><dd>{!linked ? 'Not linked yet' : linkedCount === 0 ? 'No repositories linked yet' : `${linkedCount} ${linkedCount === 1 ? 'repository' : 'repositories'} linked`}</dd>
        </dl>
        <div className="app-settings-github-actions">
          {linked && <Button variant="outline" size="sm" className={`${buttonClass} settings-button-secondary`} nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>Open code review</Button>}
          {!linked && canConnect && <Button type="button" size="sm" className={`${buttonClass} settings-button-primary app-settings-connect`} disabled={isConnecting} onClick={() => void startConnect()}>
            {connectLabel(isConnecting, 'Continue on GitHub')}
          </Button>}
          {canConnect && manageUrl && <a className={`${buttonClass} settings-button-ghost app-settings-external`} href={manageUrl} target="_blank" rel="noopener noreferrer" aria-label="Manage on GitHub, opens in a new tab">Manage on GitHub <ExternalLink aria-hidden="true" /></a>}
        </div>
      </div>
    </div>
  }

  return <>
    {body}
    <GithubReturnDialog headingId="github" canRetry={false} />
  </>
}
