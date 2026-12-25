import { Link } from 'react-router'
import { ChevronRight } from 'lucide-react'
import { GithubConnection } from '@/components/github/github-connection'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { getApiKeyCounts } from '@/libs/api-keys/describe'
import { useApiKeys } from '@/libs/api-keys/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canManageApiKeys } from '@/libs/workspaces/permissions'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { SettingsPageHeader } from './settings-page-header'
import { sectionTitles } from './sections'
import '@/components/settings/settings-button.css'

export function IntegrationsSection() {
  const { title, description } = sectionTitles.integrations
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role } = useWorkspaceRole()
  const allowed = canManageApiKeys(role)
  const { keys, hasLoaded, isLoading, error } = useApiKeys(workspaceId, { enabled: allowed })
  const counts = hasLoaded ? getApiKeyCounts(keys) : null

  return <>
    <SettingsPageHeader title={title} description={description} />
    <SettingsSection
      id="github"
      title="GitHub"
      description="Connect GitHub to this workspace to see scan results for your pull requests and decide what is safe."
      headingTabIndex={-1}
    >
      <SettingsRow rowId="workspace-github" label="Accounts" wide>
        <GithubConnection />
      </SettingsRow>
    </SettingsSection>
    {allowed && (
      <SettingsSection
        id="api-keys"
        title="API keys"
        description="Let tools and scanners read this workspace’s policies with a read-only key."
      >
        <SettingsRow rowId="workspace-api-keys" label="Access" wide>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-(--text-primary)">
              {isLoading
                ? <span className="text-(--text-muted)">Loading key count…</span>
                : error || !counts
                  ? <span className="text-(--text-muted)">Manage read-only keys for external tools</span>
                  : <>
                    <span>{counts.active} active {counts.active === 1 ? 'key' : 'keys'}</span>
                    {counts.stale > 0 && <>
                      <span className="text-(--text-muted)"> · </span>
                      <span className="font-medium text-(--warning-text)">{counts.stale} not used in 90 days</span>
                    </>}
                  </>}
            </span>
            <Link
              to={withWorkspaceId('/api-keys', workspaceId)}
              className="settings-button settings-button-secondary settings-button-sm"
            >
              Manage API keys
              <ChevronRight aria-hidden="true" />
            </Link>
          </div>
        </SettingsRow>
      </SettingsSection>
    )}
  </>
}
