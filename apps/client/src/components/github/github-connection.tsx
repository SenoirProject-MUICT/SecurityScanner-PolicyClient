import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ExternalLink, LoaderCircle } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConnectGithubDialog } from '@/components/github/connect-github-dialog'
import { GithubReturnDialog } from '@/components/github/github-return-dialog'
import { GithubIcon } from '@/components/github-icon'
import { parseGithubAppReturn } from '@/libs/repositories/callback'
import { safeHttpsUrl } from '@/libs/platform/urls'
import { useGithubAppStatus, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useCanConnectGithubApp } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './github-connection.css'

const buttonClass = 'settings-button settings-button-sm'
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/** Workspace-scoped status and the actions granted by the existing workspace connection rules. */
export function GithubConnection() {
  const [searchParams] = useSearchParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { status, isLoading: isStatusLoading, error: statusError, refetch } = useGithubAppStatus()
  const connectionQuery = useRepositoryConnections()
  const { canConnect, isLoading: isAccessLoading } = useCanConnectGithubApp()
  const { startConnect, isConnecting } = useConnectGithub()
  const [returned] = useState(() => Boolean(parseGithubAppReturn(searchParams)))
  const [dialog, setDialog] = useState({ key: 0, open: false, replace: false })
  const [confirmingReplace, setConfirmingReplace] = useState(false)
  const connection = connectionQuery.connections[0] ?? null
  const linkedCount = connection?.repositories.filter((repository) => repository.isLinked).length ?? 0

  const open = (replace: boolean) => setDialog((current) => ({ key: current.key + 1, open: true, replace }))
  const connectButton = (label = 'Connect GitHub') => <Button type="button" className={`${buttonClass} settings-button-primary app-settings-connect`} onClick={() => open(false)}>{label}</Button>

  let body
  if (isStatusLoading || isAccessLoading || connectionQuery.isLoading) {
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
  } else if (!status.configured || (!(status.installation.connected && connection !== null) && (!canConnect || status.source === 'server_settings'))) {
    // Not connected: either no App yet (the dialog creates one), or the server already has one that this
    // workspace has not installed (the owner links it through GitHub's install page, as before).
    const needsInstall = status.configured
    body = <div className="app-settings-github-copy">
      <strong className="app-settings-heading">Not connected</strong>
      {canConnect
        ? <>
          <p className="app-settings-github-description">Connect a GitHub account or organization so Zentra can review its pull requests against your policies. Your policies work without it.</p>
          <div className="app-settings-github-actions">{needsInstall
            ? <Button type="button" className={`${buttonClass} settings-button-primary app-settings-connect`} disabled={isConnecting} onClick={() => void startConnect()}>
              {isConnecting ? <><LoaderCircle className="app-settings-spin" aria-hidden="true" data-icon="inline-start" />Opening GitHub…</> : 'Connect GitHub'}
            </Button>
            : connectButton(returned ? 'Try again' : 'Connect GitHub')}</div>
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
          {canConnect && status.source === 'server_settings' && <><dt>Managed by</dt><dd>Server settings</dd></>}
          {connection && <><dt>Connected on</dt><dd>{dateFormat.format(new Date(connection.connectedAt))}</dd></>}
          <dt>Repositories</dt><dd>{!linked ? 'Not linked yet' : linkedCount === 0 ? 'No repositories linked yet' : `${linkedCount} ${linkedCount === 1 ? 'repository' : 'repositories'} linked`}</dd>
        </dl>
        <div className="app-settings-github-actions">
          {linked && <Button variant="outline" size="sm" className={`${buttonClass} settings-button-secondary`} nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>Open code review</Button>}
          {!linked && canConnect && <Button type="button" size="sm" className={`${buttonClass} settings-button-primary`} disabled={isConnecting} onClick={() => void startConnect()}>
            {isConnecting ? <><LoaderCircle className="app-settings-spin" aria-hidden="true" data-icon="inline-start" />Opening GitHub…</> : 'Continue on GitHub'}
          </Button>}
          {canConnect && manageUrl && <a className={`${buttonClass} settings-button-ghost app-settings-external`} href={manageUrl} target="_blank" rel="noopener noreferrer" aria-label="Manage on GitHub, opens in a new tab">Manage on GitHub <ExternalLink aria-hidden="true" /></a>}
          {canConnect && status.canReplace && <Button type="button" variant="ghost" size="sm" className={`${buttonClass} settings-button-ghost`} onClick={() => setConfirmingReplace(true)}>{linked ? 'Replace GitHub App' : 'Start over'}</Button>}
        </div>
        {canConnect && status.source === 'server_settings' && <p className="app-settings-github-description">This app is set in the server’s settings, so it can’t be replaced here.</p>}
        {canConnect && status.source === 'in_app' && !status.canReplace && <p className="app-settings-github-description">Only an owner of the workspace that connected this app can replace it.</p>}
      </div>
    </div>
  }

  return <>
    {body}
    {dialog.open && canConnect && <ConnectGithubDialog
      key={dialog.key}
      open aboveSettings
      confirmReplace={dialog.replace}
      onClose={() => setDialog((current) => ({ ...current, open: false }))}
      restoreFocus={() => window.requestAnimationFrame(() => document.getElementById('workspace-github-connection')?.focus({ preventScroll: true }))}
    />}
    {!isAccessLoading && <GithubReturnDialog headingId="workspace-github-connection" canRetry={canConnect} />}
    <AlertDialog open={confirmingReplace} onOpenChange={setConfirmingReplace}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{status?.installation.connected ? 'Replace the GitHub app?' : 'Start over?'}</AlertDialogTitle>
          <AlertDialogDescription>{status?.installation.connected ? 'Zentra will create a new GitHub app and use it instead. Repositories linked through the old app stop syncing until they are connected again. The old app stays on GitHub until you delete it.' : 'The app you created on GitHub stays there until you delete it.'}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setConfirmingReplace(false); open(true) }}>{status?.installation.connected ? 'Replace' : 'Start over'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
