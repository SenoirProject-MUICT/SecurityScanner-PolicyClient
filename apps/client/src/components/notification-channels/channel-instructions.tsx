import { ExternalLink } from 'lucide-react'
import { Link } from 'react-router'
import type { ChannelProvider } from '@/libs/notification-channels/types'
import { ChannelLogo } from './channel-logos'

const SLACK_APPS_URL = 'https://api.slack.com/apps'

export function ChannelSetupInstructions({
  provider,
  mode = 'connect',
}: {
  provider: ChannelProvider
  mode?: 'connect' | 'replace'
}) {
  if (provider === 'slack') {
    return (
      <div className="nc-guide">
        <h3 className="nc-guide-title">
          <ChannelLogo provider="slack" size={16} />
          <span>{mode === 'replace' ? 'Get a new address from Slack' : 'Get the address from Slack'}</span>
        </h3>
        <ol className="nc-steps">
          <li>
            <div>
              {mode === 'replace'
                ? 'Open your app on Slack’s app page.'
                : 'Create a small Slack app for incoming webhooks.'}
              <div>
                <a
                  href={SLACK_APPS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="settings-button settings-button-secondary settings-button-sm nc-guide-btn"
                >
                  {mode === 'replace' ? 'Open Slack’s app page' : 'Create the Slack app'}
                  <ExternalLink aria-hidden="true" />
                </a>
              </div>
            </div>
          </li>
          {mode === 'connect' && <li><div>Choose your Slack workspace.</div></li>}
          <li>
            <div>
              Open <strong>Incoming Webhooks</strong>, select <strong>Add New Webhook to Workspace</strong> and choose the channel.
            </div>
          </li>
          <li>
            <div>
              {mode === 'replace'
                ? 'Copy the new webhook address and paste it here. Remove the old webhook in Slack.'
                : 'Copy the webhook address and paste it here.'}
            </div>
          </li>
        </ol>
        <p className="nc-guide-note">
          Private channel? You must be a member. A Slack admin may have to approve the app.{' '}
          <Link to="/help/channels" className="nc-inline-link">Read the setup guide</Link>
        </p>
      </div>
    )
  }

  return (
    <div className="nc-guide">
      <h3 className="nc-guide-title">
        <ChannelLogo provider="discord" size={16} />
        <span>{mode === 'replace' ? 'Get a new address from Discord' : 'Get the address from Discord'}</span>
      </h3>
      <ol className="nc-steps">
        <li>
          <div>
            In Discord, open <strong>Server Settings</strong>, then <strong>Integrations</strong>.
          </div>
        </li>
        <li>
          <div>
            Select <strong>Webhooks</strong>, then <strong>New Webhook</strong> and choose the channel.
          </div>
        </li>
        <li>
          <div>
            {mode === 'replace'
              ? 'Select Copy Webhook URL and paste it here. Delete the old webhook in Discord.'
              : 'Select Copy Webhook URL and paste it here.'}
          </div>
        </li>
      </ol>
      <p className="nc-guide-note">
        You need the Manage Webhooks permission in Discord.{' '}
        <Link to="/help/channels" className="nc-inline-link">Read the setup guide</Link>
      </p>
    </div>
  )
}
