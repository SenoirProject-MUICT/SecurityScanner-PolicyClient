import { CircleCheck, CirclePause, OctagonX } from 'lucide-react'
import type { NotificationChannel } from '@/libs/notification-channels/types'

export function ChannelStatusLabel({
  channel,
  className = '',
}: {
  channel: Pick<NotificationChannel, 'status' | 'paused'>
  className?: string
}) {
  if (channel.status === 'broken') {
    return (
      <span className={`nc-status is-bad${className ? ` ${className}` : ''}`}>
        <OctagonX aria-hidden="true" />
        <span>Not working</span>
      </span>
    )
  }
  if (channel.paused) {
    return (
      <span className={`nc-status is-paused${className ? ` ${className}` : ''}`}>
        <CirclePause aria-hidden="true" />
        <span>Paused</span>
      </span>
    )
  }
  return (
    <span className={`nc-status is-on${className ? ` ${className}` : ''}`}>
      <CircleCheck aria-hidden="true" />
      <span>On</span>
    </span>
  )
}
