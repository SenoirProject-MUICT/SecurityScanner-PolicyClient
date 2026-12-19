import { GithubConnection } from '@/components/github/github-connection'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'

export default function WorkspaceGithubSection() {
  return <>
    <SectionHeader section={sectionById('github')} />
    <SettingsSection id="workspace-github-connection" headingLevel="h3" headingTabIndex={-1} title="This workspace" description="See which GitHub account is linked and how many repositories are available.">
      <SettingsRow rowId="workspace-github" label="Connection" wide>
        <GithubConnection />
      </SettingsRow>
    </SettingsSection>
  </>
}
