import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { apiBaseUrl } from '@/libs/api/client'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useOpenSettings } from '@/components/shell/open-settings'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'

function useApiHealth(enabled: boolean) {
  return useQuery({
    queryKey: ['api-health', apiBaseUrl], enabled, retry: false, refetchOnWindowFocus: false, staleTime: 60_000,
    queryFn: async () => {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 4000)
      try {
        const response = await fetch(`${apiBaseUrl}/health`, { signal: controller.signal })
        if (!response.ok) throw new Error(String(response.status))
        return true
      } finally { window.clearTimeout(timer) }
    },
  })
}

export default function AboutSection() {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const health = useApiHealth(isProd)
  const openSettings = useOpenSettings()
  return <>
    <SectionHeader section={sectionById('about')} />
    <SettingsSection id="about-zentra" headingLevel="h3" title="This installation" description="Zentra, policy review for pull requests.">
      <SettingsRow rowId="version" label="Version" help="Zentra, policy review for pull requests.">
        <div className="so-inline"><span className="so-tabular">{APP_BUILD_LABEL}</span><CopyButton content={APP_BUILD_LABEL} variant="outline" aria-label="Copy version" /></div>
      </SettingsRow>
      <SettingsRow rowId="server" label="Server status" help="Sign-in and data go through the Zentra API.">
        {isProd
          ? health.isPending ? <span className="so-status">Checking…</span>
            : health.isError ? <span className="so-status is-danger" role="status">Can’t reach the server</span>
            : <span className="so-status is-success" role="status">Connected</span>
          : <span className="so-status is-warning" role="status">Local demo mode</span>}
      </SettingsRow>
      <SettingsRow label="Release notes" help="What changed in each version.">
        <div><Button type="button" variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" onClick={() => openSettings('whats-new')}>Open What’s new</Button></div>
      </SettingsRow>
      {workspaceId && <SettingsRow label="GitHub and updates" help="The GitHub connection and the update check are installation-wide settings.">
        <div><Link className="so-link" to={withWorkspaceId('/app-settings', workspaceId)}>Open GitHub and update settings</Link></div>
      </SettingsRow>}
    </SettingsSection>
  </>
}
