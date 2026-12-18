import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { GithubConnection } from '@/components/github/github-connection'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { apiBaseUrl } from '@/libs/api/client'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import { useOpenSettings } from '@/components/shell/open-settings'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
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

// TODO(P-B): this page (GitHub connection, server, updates) moves to Administration; it stays here and
// is linked from Settings > About until then. The Settings overlay itself shows no GitHub or update controls.
export function AppSettingsPage() {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const { info, canManageUpdates: isUpdateAdmin, refetch: refetchUpdates, isFetching: isFetchingUpdates } = useUpdateInfo()
  const showUpdateDialog = useUpdateUiStore((state) => state.show)
  const health = useApiHealth(isProd)
  const openSettings = useOpenSettings()
  const available = isUpdateAdmin && info?.updateAvailable ? info.latest : null

  return <div className="settings-page">
    <header className="settings-header">
      <h1>App settings</h1>
      <p>Settings for this Zentra installation. They apply to everyone who uses it, in every workspace.</p>
    </header>

    <SettingsSection id="app-settings-github" headingTabIndex={-1} title="GitHub" description="Review pull requests against your policies.">
      <SettingsRow label="Connection" help="One GitHub account or organization for this installation." wide>
        <GithubConnection />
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
          <Button variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" onClick={() => openSettings('whats-new')}>What’s new</Button>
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
