import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { apiBaseUrl } from '@/libs/api/client'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { GithubReturnDialog } from '@/components/github/github-return-dialog'
import { useOpenSettings } from '@/components/shell/open-settings'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import '@/components/settings/settings-button.css'

function useApiHealth(enabled: boolean) {
  return useQuery({
    queryKey: ['api-health', apiBaseUrl], enabled, retry: false, refetchOnWindowFocus: false, staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const response = await fetch(`${apiBaseUrl}/health`, { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) })
      if (!response.ok) throw new Error(String(response.status))
      return true
    },
  })
}

export default function AboutSection() {
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const version = useRef<HTMLSpanElement>(null)
  const health = useApiHealth(isProd)
  const openSettings = useOpenSettings()
  return <>
    <SectionHeader section={sectionById('about')} />
    <SettingsSection id="about-zentra" headingLevel="h3" title="This installation" description="Zentra, policy review for pull requests.">
      <SettingsRow rowId="version" label="Version" help="Zentra, policy review for pull requests.">
        <div className="so-inline flex-wrap"><span ref={version} className="so-tabular select-text">{APP_BUILD_LABEL}</span><CopyButton content={APP_BUILD_LABEL} selectTarget={version} selectionLabel="version" variant="outline" aria-label="Copy version" hintClassName="basis-full text-xs text-muted-foreground" /></div>
      </SettingsRow>
      <SettingsRow rowId="server" label="Server status" help="Sign-in and data go through the Zentra API.">
        {isProd
          ? health.isPending ? <span className="so-status">Checking…</span>
            : health.isError ? <span className="so-status is-danger" role="status">Can’t reach the server</span>
            : <span className="so-status is-success" role="status">Connected</span>
          : <div>
              <span className="so-status is-warning" role="status">Local demo mode</span>
              <p className="text-sm text-muted-foreground">Your policies and account stay in this browser.</p>
            </div>}
      </SettingsRow>
      <SettingsRow rowId="release-notes" label="Release notes" help="What changed in each version.">
        <div><Button type="button" variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" onClick={() => openSettings('whats-new')}>Open What’s new</Button></div>
      </SettingsRow>
    </SettingsSection>
    <GithubReturnDialog headingId="so-heading-about" />
  </>
}
