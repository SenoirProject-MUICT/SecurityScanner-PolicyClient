import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('settings')
  if (provider === 'slack') {
    return (
      <div className="nc-guide">
        <h3 className="nc-guide-title">
          <ChannelLogo provider="slack" size={16} />
          <span>{t(mode === 'replace' ? 'notificationChannels.instructions.slackReplaceTitle' : 'notificationChannels.instructions.slackTitle')}</span>
        </h3>
        <ol className="nc-steps">
          <li>
            <div>
              {t(mode === 'replace' ? 'notificationChannels.instructions.slackReplaceStep' : 'notificationChannels.instructions.slackStep')}
              <div>
                <a
                  href={SLACK_APPS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="settings-button settings-button-secondary settings-button-sm nc-guide-btn"
                >
                  {t(mode === 'replace' ? 'notificationChannels.instructions.slackReplaceLink' : 'notificationChannels.instructions.slackLink')}
                  <ExternalLink aria-hidden="true" />
                </a>
              </div>
            </div>
          </li>
          {mode === 'connect' && <li><div>{t('notificationChannels.instructions.slackChoose')}</div></li>}
          <li>
            <div>
              {t('notificationChannels.instructions.slackWebhooks')} <strong>{t('notificationChannels.instructions.slackWebhooksStrong')}</strong>{t('notificationChannels.instructions.slackAdd')} <strong>{t('notificationChannels.instructions.slackAddStrong')}</strong> {t('notificationChannels.instructions.slackAddTail')}
            </div>
          </li>
          <li>
            <div>
              {t(mode === 'replace' ? 'notificationChannels.instructions.slackReplaceCopy' : 'notificationChannels.instructions.slackCopy')}
            </div>
          </li>
        </ol>
        <p className="nc-guide-note">
          {t('notificationChannels.instructions.slackNoteBefore')}{' '}
          <Link to="/help/channels" className="nc-inline-link">{t('notificationChannels.instructions.guide')}</Link>
        </p>
      </div>
    )
  }

  return (
    <div className="nc-guide">
      <h3 className="nc-guide-title">
        <ChannelLogo provider="discord" size={16} />
        <span>{t(mode === 'replace' ? 'notificationChannels.instructions.discordReplaceTitle' : 'notificationChannels.instructions.discordTitle')}</span>
      </h3>
      <ol className="nc-steps">
        <li>
          <div>
            {t('notificationChannels.instructions.discordSettings')} <strong>{t('notificationChannels.instructions.discordSettingsStrong')}</strong>{t('notificationChannels.instructions.discordThen')} <strong>{t('notificationChannels.instructions.discordIntegrationsStrong')}</strong>{t('notificationChannels.instructions.discordWebhooksTail')}
          </div>
        </li>
        <li>
          <div>
            {t('notificationChannels.instructions.discordWebhooks')} <strong>{t('notificationChannels.instructions.discordWebhooksStrong')}</strong>{t('notificationChannels.instructions.discordThen2')} <strong>{t('notificationChannels.instructions.discordNewStrong')}</strong>{t('notificationChannels.instructions.discordChannelTail')}
          </div>
        </li>
        <li>
          <div>
            {t(mode === 'replace' ? 'notificationChannels.instructions.discordReplaceCopy' : 'notificationChannels.instructions.discordCopy')}
          </div>
        </li>
      </ol>
      <p className="nc-guide-note">
        {t('notificationChannels.instructions.discordNoteBefore')}{' '}
        <Link to="/help/channels" className="nc-inline-link">{t('notificationChannels.instructions.guide')}</Link>
      </p>
    </div>
  )
}
