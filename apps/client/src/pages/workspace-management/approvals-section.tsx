import { PolicyReviewSettings } from '@/components/policy-review-settings'
import { ApprovalSetting } from '@/components/scan-reviews/approval-setting'
import { SettingsSection } from '@/components/settings/settings-section'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { sectionTitles } from './sections'
import { SettingsPageHeader } from './settings-page-header'

export function ApprovalsSection() {
  const { reviewStatus, settings } = useWorkspaceSettings()
  const { canManageRiskTypes } = useWorkspacePermissions()
  const { title, description } = sectionTitles['policy-review']
  return <>
    <SettingsPageHeader title={title} description={description} />
    <SettingsSection id="policy-approvals" title="Policies" description="Whether a new or edited policy waits for approval." headingTabIndex={-1}>
      <PolicyReviewSettings />
    </SettingsSection>
    <SettingsSection id="pull-request-approvals" title="Pull requests" description="Who can mark a pull request safe in a security review." headingTabIndex={-1}>
      <ApprovalSetting canManage={canManageRiskTypes} ready={Boolean(settings) || reviewStatus === 'unavailable'} />
    </SettingsSection>
  </>
}
