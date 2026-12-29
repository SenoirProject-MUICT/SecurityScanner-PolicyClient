import { useTranslation } from 'react-i18next'
import { PolicyReviewSettings } from '@/components/policy-review-settings'
import { ApprovalSetting } from '@/components/scan-reviews/approval-setting'
import { SettingsSection } from '@/components/settings/settings-section'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { sectionDescriptionText, sectionTitleText } from './sections'
import { SettingsPageHeader } from './settings-page-header'

export function ApprovalsSection() {
  const { t } = useTranslation('settings')
  const { reviewStatus, settings } = useWorkspaceSettings()
  const { canManageRiskTypes } = useWorkspacePermissions()
  const title = sectionTitleText('policy-review', t)
  const description = sectionDescriptionText('policy-review', t)
  return <>
    <SettingsPageHeader title={title} description={description} />
    <SettingsSection id="policy-approvals" title={t('workspace.sub.policy-approvals')} description={t('workspace.approvals.policiesDescription')} headingTabIndex={-1}>
      <PolicyReviewSettings />
    </SettingsSection>
    <SettingsSection id="pull-request-approvals" title={t('workspace.sub.pull-request-approvals')} description={t('workspace.approvals.pullRequestsDescription')} headingTabIndex={-1}>
      <ApprovalSetting canManage={canManageRiskTypes} ready={Boolean(settings) || reviewStatus === 'unavailable'} />
    </SettingsSection>
  </>
}
