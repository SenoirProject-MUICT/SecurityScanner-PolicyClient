import { useTranslation } from 'react-i18next'
import { CircleCheck, CircleX } from 'lucide-react'

const SENT = [
  'notificationChannels.privacy.sentWhat',
  'notificationChannels.privacy.sentNames',
  'notificationChannels.privacy.sentLink',
] as const

const NEVER_SENT = [
  'notificationChannels.privacy.neverPolicy',
  'notificationChannels.privacy.neverCode',
  'notificationChannels.privacy.neverFindings',
  'notificationChannels.privacy.neverSecrets',
] as const

export function ChannelPrivacySummary() {
  const { t } = useTranslation('settings')
  return (
    <div className="nc-privacy">
      <div className="nc-privacy-grid">
        <div>
          <h4>{t('notificationChannels.privacy.sent')}</h4>
          <ul className="nc-leaves">
            {SENT.map((item) => (
              <li key={item}>
                <span className="nc-status is-ok">
                  <CircleCheck aria-hidden="true" />
                  <span>{t(item)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h4>{t('notificationChannels.privacy.neverSent')}</h4>
          <ul className="nc-leaves">
            {NEVER_SENT.map((item) => (
              <li key={item}>
                <span className="nc-status is-no">
                  <CircleX aria-hidden="true" />
                  <span>{t(item)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <p className="nc-foot-note">
        {t('notificationChannels.privacy.note')}
      </p>
    </div>
  )
}
