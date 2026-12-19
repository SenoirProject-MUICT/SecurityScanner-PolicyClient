import { GithubConnection } from '@/components/github/github-connection'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { SettingsPageHeader } from './settings-page-header'
import { sectionTitles } from './sections'

export function IntegrationsSection() {
  const { title, description } = sectionTitles.integrations
  return <>
    <SettingsPageHeader title={title} description={description} />
    <SettingsSection
      id="github"
      title="GitHub"
      description="Connect GitHub to this workspace and review pull requests against your policies."
      headingTabIndex={-1}
    >
      <SettingsRow rowId="workspace-github" label="Connection" wide>
        <GithubConnection />
      </SettingsRow>
    </SettingsSection>
  </>
}
