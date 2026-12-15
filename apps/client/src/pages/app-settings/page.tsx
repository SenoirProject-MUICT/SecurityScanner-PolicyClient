import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, ExternalLink, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { GithubIcon } from '@/components/github-icon'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { apiBaseUrl } from '@/libs/api/client'
import { parseGithubCallback, withoutGithubCallback } from '@/libs/repositories/callback'
import { useGithubStatus, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { BRAND } from '@/constants/brand'
import './page.css'

function useApiHealth(enabled: boolean) {
  return useQuery({
    queryKey: ['api-health', apiBaseUrl],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
    queryFn: async () => {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 4000)
      try {
        const response = await fetch(`${apiBaseUrl}/health`, { signal: controller.signal })
        if (!response.ok) throw new Error(String(response.status))
        return true
      } finally {
        window.clearTimeout(timer)
      }
    },
  })
}

export function AppSettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const { canConnectGitHub, isLoading: isAccessLoading } = useWorkspacePermissions()
  const { connections, isLoading: isConnectionsLoading } = useRepositoryConnections()
  const { configured, isLoading: isStatusLoading } = useGithubStatus()
  const { startConnect, isConnecting } = useConnectGithub()
  const { info, canManageUpdates: isUpdateAdmin, refetch: refetchUpdates, isFetching: isFetchingUpdates } = useUpdateInfo()
  const showUpdateDialog = useUpdateUiStore((state) => state.show)
  const health = useApiHealth(isProd)

  const outcome = parseGithubCallback(searchParams)
  const failed = outcome?.kind === 'error' ? outcome : null
  const connection = connections[0] ?? null
  const linkedCount = connection?.repositories.filter((repository) => repository.isLinked).length ?? 0
  const isGithubLoading = isConnectionsLoading || isStatusLoading || isAccessLoading

  useEffect(() => {
    if (searchParams.get('github') !== 'connected') return
    toast.success('GitHub connected', { id: 'github-callback', description: 'Your repositories are importing now.' })
    setSearchParams(withoutGithubCallback, { replace: true })
  }, [searchParams, setSearchParams])

  const clearOutcome = () => setSearchParams(withoutGithubCallback, { replace: true })
  const available = isUpdateAdmin && info?.updateAvailable ? info.latest : null
  const retryLabel = failed ? 'Try again' : 'Connect GitHub'

  return <div className="settings-page">
    <header className="settings-header">
      <h1>App settings</h1>
      <p>Settings for this Zentra installation. They apply to everyone who uses it, in every workspace.</p>
    </header>

    <SettingsSection id="app-settings-github" title="GitHub" description="Review pull requests against your policies.">
      <SettingsRow label="Connection" help="One GitHub account or organization for this installation." wide>
        {failed && <div role="alert" className="app-settings-alert">
          <AlertCircle aria-hidden="true" />
          <div className="app-settings-alert-copy">
            <strong>Could not connect GitHub</strong>{' '}
            <span>{failed.message}</span>
          </div>
          <button type="button" className="app-settings-alert-dismiss" aria-label="Dismiss" onClick={clearOutcome}><X aria-hidden="true" /></button>
        </div>}

        {isGithubLoading ? <div className="app-settings-github-skeleton" aria-hidden="true">
          <div className="app-settings-skeleton-lines">
            <Skeleton className="settings-skeleton app-settings-skeleton-line-lg" />
            <Skeleton className="settings-skeleton app-settings-skeleton-line-sm" />
            <Skeleton className="settings-skeleton app-settings-skeleton-button" />
          </div>
        </div>
          : connection
            ? <div className="app-settings-github">
              <span className="app-settings-github-mark" aria-hidden="true"><GithubIcon /></span>
              <div className="app-settings-github-body">
                <div className="app-settings-owner">
                  <strong>{connection.accountLogin}</strong>
                  <span className="sr-only">, </span>
                  <span className="app-settings-pill">{connection.accountType === 'Organization' ? 'Organization' : 'Personal'}</span>
                </div>
                <span className="app-settings-status is-success"><i aria-hidden="true" />Connected</span>
                <dl className="app-settings-kv">
                  <dt>GitHub App</dt><dd>{BRAND.name} ({connection.accountLogin})</dd>
                  <dt>This workspace</dt><dd>{linkedCount === 0 ? 'No repositories linked yet' : `${linkedCount} ${linkedCount === 1 ? 'repository' : 'repositories'} linked`}</dd>
                </dl>
                <div className="app-settings-github-actions">
                  <Button variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>Open code review</Button>
                  {canConnectGitHub && connection.manageUrl && <a
                    className="settings-button settings-button-ghost settings-button-sm app-settings-external"
                    href={connection.manageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Manage on GitHub, opens in a new tab"
                  >Manage on GitHub <ExternalLink aria-hidden="true" /></a>}
                </div>
              </div>
            </div>
            : !canConnectGitHub
              ? <div className="app-settings-github-copy">
                <strong className="app-settings-heading">Not connected</strong>
                <p className="app-settings-github-description">Ask the workspace owner to connect GitHub. Your policies work without it.</p>
              </div>
              : <div className="app-settings-github-copy">
                <strong className="app-settings-heading">Not connected</strong>
                <p className="app-settings-github-description">
                  {isConnecting ? 'Finish on GitHub. This page updates when you come back.' : 'Connect a GitHub account or organization so Zentra can review its pull requests against your policies. Your policies work without it.'}
                </p>
                {configured === false && !isConnecting
                  ? <p className="app-settings-github-description">GitHub isn’t set up on this server yet.</p>
                  : <div className="app-settings-github-actions">
                    <Button
                      type="button"
                      className="settings-button settings-button-primary settings-button-sm app-settings-connect"
                      disabled={isConnecting}
                      onClick={() => void startConnect()}
                    >
                      {isConnecting ? <><LoaderCircle className="app-settings-spin" aria-hidden="true" data-icon="inline-start" />Opening GitHub…</> : retryLabel}
                    </Button>
                  </div>}
              </div>}
      </SettingsRow>
    </SettingsSection>

    <SettingsSection id="app-settings-server" title="Server" description="Where Zentra keeps your policies and accounts.">
      <SettingsRow label="Connection" help="Sign-in and data go through the Zentra API.">
        {isProd
          ? health.isError
            ? <>
              <span className="app-settings-status is-danger"><i aria-hidden="true" />Can't reach the server</span>
              <p className="app-settings-github-description">Check that the Zentra API is running at {apiBaseUrl}.</p>
            </>
            : <>
              <span className="app-settings-status is-success"><i aria-hidden="true" />Connected</span>
              <p className="app-settings-endpoint">{apiBaseUrl}</p>
            </>
          : <>
            <span className="app-settings-status is-warning"><i aria-hidden="true" />Local demo mode</span>
            <p className="app-settings-github-description">Your policies and account stay in this browser.</p>
          </>}
        {import.meta.env.DEV && <p className="app-settings-dev-note">Configure <code>VITE_API_BASE_URL</code> in <code>apps/client/.env</code> and Supabase server keys in <code>apps/backend/.env</code>.</p>}
      </SettingsRow>
    </SettingsSection>

    <SettingsSection id="app-settings-about" title="About" description="The version of Zentra you are using.">
      <SettingsRow label="Version" help="Release notes for every version.">
        <div className="app-settings-inline">
          <span className="app-settings-version">{APP_BUILD_LABEL}</span>
          <Button variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" onClick={() => showUpdateDialog('history')}>What’s new</Button>
        </div>
      </SettingsRow>
      {isUpdateAdmin && <SettingsRow label="Updates" help="Checked when you open Zentra.">
        {info?.checkError
          ? <div className="app-settings-updates">
            <span className="app-settings-status is-danger"><i aria-hidden="true" />{info.checkError}</span>
            <Button variant="ghost" size="sm" className="settings-button settings-button-ghost settings-button-sm" disabled={isFetchingUpdates} onClick={() => void refetchUpdates()}>Try again</Button>
          </div>
          : available
            ? <div className="app-settings-updates">
              <span className="app-settings-status is-warning"><i aria-hidden="true" />v{available.version} is available.</span>
              <Button size="sm" className="settings-button settings-button-primary settings-button-sm" onClick={() => showUpdateDialog('update')}>View update</Button>
            </div>
            : info?.latest
              ? <span className="app-settings-status is-success"><i aria-hidden="true" />You have the latest release.</span>
              : <span className="settings-muted">No release has been published yet.</span>}
      </SettingsRow>}
    </SettingsSection>
  </div>
}
