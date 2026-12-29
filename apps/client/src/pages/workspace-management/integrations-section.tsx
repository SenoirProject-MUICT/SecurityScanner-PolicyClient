import { Link, useNavigate, useSearchParams } from 'react-router'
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
import { displayWorkspaceName } from '@/libs/workspaces'
import { useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canManageApiKeys } from '@/libs/workspaces/permissions'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { SettingsPageHeader } from './settings-page-header'
import { sectionTitles } from './sections'
import '@/components/settings/settings-button.css'

export function IntegrationsSection() {
  const { title, description } = sectionTitles.integrations
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const channelId = params.get('channel')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { workspaces } = useWorkspaces()
  const workspace = workspaces.find((item) => item.id === workspaceId)
  const workspaceName = workspace ? displayWorkspaceName(workspace.name) : 'this workspace'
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
          <span className="sr-only">Loading channel</span>
          <div className="nc-skel-row">
            <Skeleton style={{ width: '32%', height: 18 }} />
            <Skeleton style={{ width: '54%', height: 14 }} />
          </div>
        </div>
      ) : channel ? (
        <ChannelDetail
          key={channel.id}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          channel={channel}
          canManage={Boolean(channelsQuery.data?.canManage)}
          backHref={backHref}
          onDeleted={() => navigate(backHref, { replace: true })}
        />
      ) : (
        <div className="nc-note" role="status">
          <span>This channel was disconnected or could not be found.</span>
          <Link to={backHref} className="nc-inline-link">Back to Integrations</Link>
        </div>
      )}
    </>
  }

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
    {workspaceId && (
      <NotificationChannelsSection
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        channelLink={channelLink}
      />
    )}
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
