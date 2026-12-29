import { useTranslation } from 'react-i18next'
import { CircleCheck, CirclePause, OctagonX } from 'lucide-react'
import type { NotificationChannel } from '@/libs/notification-channels/types'

export function ChannelStatusLabel({
  channel,
  className = '',
}: {
  channel: Pick<NotificationChannel, 'status' | 'paused'>
  className?: string
}) {
  const { t } = useTranslation('settings')
  if (channel.status === 'broken') {
    return (
      <span className={`nc-status is-bad${className ? ` ${className}` : ''}`}>
        <OctagonX aria-hidden="true" />
        <span>{t('notificationChannels.status.notWorking')}</span>
      </span>
    )
  }
  if (channel.paused) {
    return (
      <span className={`nc-status is-paused${className ? ` ${className}` : ''}`}>
        <CirclePause aria-hidden="true" />
        <span>{t('notificationChannels.status.paused')}</span>
      </span>
    )
  }
  return (
    <span className={`nc-status is-on${className ? ` ${className}` : ''}`}>
      <CircleCheck aria-hidden="true" />
      <span>{t('notificationChannels.status.on')}</span>
    </span>
  )
}
