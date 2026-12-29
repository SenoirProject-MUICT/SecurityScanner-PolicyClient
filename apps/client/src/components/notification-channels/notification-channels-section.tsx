import { useState } from 'react'
import { ChevronRight, CircleAlert, Lock, Plus } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatMonthDay } from '@/libs/format'
import {
  CHANNEL_PROVIDER_LABEL,
  countEnabledKnownEvents,
  formatChannelHandle,
} from '@/libs/notification-channels/events'
import { useNotificationChannels } from '@/libs/notification-channels/hooks'
import type { ChannelProvider, NotificationChannel } from '@/libs/notification-channels/types'
import { CHANNEL_EVENTS } from '@/libs/notification-channels/events'
import { ChannelLogo, DiscordLogo, SlackLogo } from './channel-logos'
import { ChannelStatusLabel } from './channel-status'
import { ConnectChannelDialog } from './connect-channel-dialog'
import '@/components/settings/settings.css'
import '@/components/settings/settings-button.css'
import './notification-channels.css'

type Props = {
  workspaceId: string
  workspaceName: string
  channelLink: (channelId: string) => string
}

function channelSummary(channel: NotificationChannel): string {
  if (channel.status === 'broken') {
    return channel.brokenReason || 'Replace the webhook address'
  }
  if (channel.paused) {
    return channel.updatedAt ? `since ${formatMonthDay(channel.updatedAt)}` : 'Paused'
  }
  const enabled = countEnabledKnownEvents(channel.enabledEvents)
  return `${enabled} of ${CHANNEL_EVENTS.length} messages`
}

export function NotificationChannelsSection({ workspaceId, workspaceName, channelLink }: Props) {
  const query = useNotificationChannels(workspaceId)
  const [connectProvider, setConnectProvider] = useState<ChannelProvider | null>(null)

  const items = query.data?.items ?? []
  const canManage = query.data?.canManage ?? false
  const limit = query.data?.limit ?? 10
  const atLimit = items.length >= limit

  return (
    <section className="settings-section" aria-labelledby="slack-discord">
      <h2 id="slack-discord" className="settings-section-heading nc-section-heading">
        <span className="nc-heading-brand">
          <SlackLogo size={18} />
          <span>Slack</span>
        </span>
        <span>and</span>
        <span className="nc-heading-brand">
          <DiscordLogo width={20} />
          <span>Discord</span>
        </span>
      </h2>
      <p className="settings-section-description">
        Send workspace messages to your team’s channels.
      </p>

      <div className="settings-section-rows">
        {query.isPending ? (
          <div className="nc-skel-list" aria-busy="true">
            <span className="sr-only">Loading channels</span>
            <div className="nc-skel-row">
              <Skeleton style={{ width: '34%', height: 14 }} />
              <Skeleton style={{ width: '56%', height: 12 }} />
            </div>
            <div className="nc-skel-row">
              <Skeleton style={{ width: '28%', height: 14 }} />
              <Skeleton style={{ width: '48%', height: 12 }} />
            </div>
          </div>
        ) : query.isError ? (
          <div className="nc-note is-bad" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>Couldn’t load the channels. Messages are still being sent.</span>
            <Button
              type="button"
              variant="outline"
              className="settings-button settings-button-secondary settings-button-sm"
              onClick={() => void query.refetch()}
            >
              Try again
            </Button>
          </div>
        ) : items.length === 0 ? (
          canManage ? (
            <div className="nc-start">
              <Button
                type="button"
                variant="outline"
                className="settings-button settings-button-secondary"
                onClick={() => setConnectProvider('slack')}
              >
                <SlackLogo size={18} />
                <span>Connect Slack</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                className="settings-button settings-button-secondary"
                onClick={() => setConnectProvider('discord')}
              >
                <DiscordLogo width={20} />
                <span>Connect Discord</span>
              </Button>
            </div>
          ) : (
            <p className="nc-note">No Slack or Discord channels connected yet.</p>
          )
        ) : (
          <>
            {canManage && !atLimit && (
              <div className="nc-toolbar">
                <Button
                  type="button"
                  variant="outline"
                  className="settings-button settings-button-secondary settings-button-sm"
                  onClick={() => setConnectProvider('slack')}
                >
                  <Plus aria-hidden="true" />
                  <span>Connect a channel</span>
                </Button>
                <span className="nc-help">{items.length} of {limit} channels</span>
              </div>
            )}

            <ul className="nc-list" aria-label="Connected Slack and Discord channels">
              {items.map((channel) => (
                <li key={channel.id}>
                  <Link to={channelLink(channel.id)} className="nc-ch">
                    <span className="nc-ch-logo">
                      <ChannelLogo provider={channel.provider} size={20} />
                    </span>
                    <span className="nc-ch-name">
                      <b>{formatChannelHandle(channel.label)}</b>
                      <span className="nc-ch-provider">{CHANNEL_PROVIDER_LABEL[channel.provider]}</span>
                    </span>
                    <span className="nc-ch-state">
                      <ChannelStatusLabel channel={channel} />
                      <span className="nc-ch-meta">{channelSummary(channel)}</span>
                    </span>
                    <ChevronRight className="nc-ch-chevron" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}

        <div className="nc-section-foot">
          <Link to="/help/channels" className="nc-inline-link">What Zentra sends</Link>
          {query.data && !canManage && (
            <p className="nc-readonly">
              <Lock aria-hidden="true" />
              <span>Only the workspace owner can change this</span>
            </p>
          )}
        </div>
      </div>

      {connectProvider && (
        <ConnectChannelDialog
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          initialProvider={connectProvider}
          onClose={() => setConnectProvider(null)}
          onConnected={(created) => {
            setConnectProvider(null)
            toast.success(`${formatChannelHandle(created.label)} is connected`)
          }}
        />
      )}
    </section>
  )
}
