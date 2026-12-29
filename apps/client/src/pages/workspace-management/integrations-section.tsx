import { Link, useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import { GithubConnection } from '@/components/github/github-connection'
import { ChannelDetail } from '@/components/notification-channels/channel-detail'
import { NotificationChannelsSection } from '@/components/notification-channels/notification-channels-section'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { Skeleton } from '@/components/ui/skeleton'
import { getApiKeyCounts } from '@/libs/api-keys/describe'
import { useApiKeys } from '@/libs/api-keys/hooks'
import { useNotificationChannels } from '@/libs/notification-channels/hooks'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canManageApiKeys } from '@/libs/workspaces/permissions'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { SettingsPageHeader } from './settings-page-header'
import { sectionDescriptionText, sectionTitleText } from './sections'
import '@/components/settings/settings-button.css'

export function IntegrationsSection() {
  const { t } = useTranslation('settings')
  const title = sectionTitleText('integrations', t)
  const description = sectionDescriptionText('integrations', t)
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const channelId = params.get('channel')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { role } = useWorkspaceRole()
  const allowed = canManageApiKeys(role)
  const { keys, hasLoaded, isLoading, error } = useApiKeys(workspaceId, { enabled: allowed && !channelId })
  const channelsQuery = useNotificationChannels(workspaceId, { enabled: Boolean(channelId) })
  const counts = hasLoaded ? getApiKeyCounts(keys) : null

  const backHref = workspaceId ? `${withWorkspaceId('/workspace-management', workspaceId)}?section=integrations` : '?section=integrations'
  const channelLink = (id: string) => `${backHref}&channel=${encodeURIComponent(id)}`

  if (channelId && workspaceId) {
    const channel = channelsQuery.data?.items.find((item) => item.id === channelId)
    return <>
      <SettingsPageHeader title={title} description={description} />
      {channelsQuery.isPending ? (
        <div className="nc-skel-list" aria-busy="true">
          <span className="sr-only">{t('workspace.integrations.loadingChannel')}</span>
          <div className="nc-skel-row">
            <Skeleton style={{ width: '32%', height: 18 }} />
            <Skeleton style={{ width: '54%', height: 14 }} />
          </div>
        </div>
      ) : channel ? (
        <ChannelDetail
          key={channel.id}
          workspaceId={workspaceId}
          channel={channel}
          canManage={Boolean(channelsQuery.data?.canManage)}
          backHref={backHref}
          onDeleted={() => navigate(backHref, { replace: true })}
        />
      ) : (
        <div className="nc-note" role="status">
          <span>{t('workspace.integrations.channelGone')}</span>
          <Link to={backHref} className="nc-inline-link">{t('workspace.integrations.backToIntegrations')}</Link>
        </div>
      )}
    </>
  }

  return <>
    <SettingsPageHeader title={title} description={description} />
    <SettingsSection
      id="github"
      title={t('workspace.integrations.githubTitle')}
      description={t('workspace.integrations.githubDescription')}
      headingTabIndex={-1}
    >
      <SettingsRow rowId="workspace-github" label={t('workspace.integrations.accounts')} wide>
        <GithubConnection />
      </SettingsRow>
    </SettingsSection>
    {workspaceId && (
      <NotificationChannelsSection
        workspaceId={workspaceId}
        channelLink={channelLink}
      />
    )}
    {allowed && (
      <SettingsSection
        id="api-keys"
        title={t('workspace.integrations.apiKeysTitle')}
        description={t('workspace.integrations.apiKeysDescription')}
      >
        <SettingsRow rowId="workspace-api-keys" label={t('workspace.integrations.access')} wide>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-(--text-primary)">
              {isLoading
                ? <span className="text-(--text-muted)">{t('workspace.integrations.loadingCount')}</span>
                : error || !counts
                  ? <span className="text-(--text-muted)">{t('workspace.integrations.manageReadOnly')}</span>
                  : <>
                    <span>{t(counts.active === 1 ? 'workspace.integrations.activeOne' : 'workspace.integrations.activeMany', { count: counts.active })}</span>
                    {counts.stale > 0 && <>
                      <span className="text-(--text-muted)"> · </span>
                      <span className="font-medium text-(--warning-text)">{t('workspace.integrations.stale', { count: counts.stale })}</span>
                    </>}
                  </>}
            </span>
            <Link
              to={withWorkspaceId('/api-keys', workspaceId)}
              className="settings-button settings-button-secondary settings-button-sm"
            >
              {t('workspace.integrations.manageKeys')}
              <ChevronRight aria-hidden="true" />
            </Link>
          </div>
        </SettingsRow>
      </SettingsSection>
    )}
  </>
}
