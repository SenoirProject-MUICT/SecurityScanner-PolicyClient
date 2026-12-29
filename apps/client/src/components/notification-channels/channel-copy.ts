import type { TFunction } from 'i18next'
import type { ChannelEventDefinition } from '@/libs/notification-channels/events'

const asText = (t: TFunction<'settings'>) => t as unknown as (key: string) => string

export function eventLabel(event: ChannelEventDefinition, t: TFunction<'settings'>): string {
  return asText(t)(`notificationChannels.events.${event.key}.label`)
}

export function eventExample(event: ChannelEventDefinition, hideNames: boolean, t: TFunction<'settings'>): string {
  return asText(t)(`notificationChannels.events.${event.key}.${hideNames ? 'withoutNames' : 'withNames'}`)
}

export function eventGroupTitle(id: string, t: TFunction<'settings'>): string {
  return asText(t)(`notificationChannels.groups.${id}`)
}
