import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { eventExample, eventGroupTitle, eventLabel } from './channel-copy'
import { Switch } from '@/components/ui/switch'
import { CHANNEL_EVENT_GROUPS, CHANNEL_EVENTS } from '@/libs/notification-channels/events'

type Props = {
  enabledEvents: readonly string[]
  hideNames: boolean
  disabled?: boolean
  broken?: boolean
  onToggleEvent: (eventKey: string, enabled: boolean) => void
  onToggleHideNames: (hideNames: boolean) => void
}

export function ChannelEventToggles({
  enabledEvents,
  hideNames,
  disabled = false,
  broken = false,
  onToggleEvent,
  onToggleHideNames,
}: Props) {
  const { t } = useTranslation('settings')
  const id = useId()
  const enabledSet = new Set(enabledEvents)

  return (
    <div className="nc-events">
      {CHANNEL_EVENT_GROUPS.map((group) => {
        const events = CHANNEL_EVENTS.filter((event) => event.group === group.id)
        return (
          <section key={group.id} className="nc-group" aria-labelledby={`${id}-${group.id}`}>
            <h3 id={`${id}-${group.id}`}>{eventGroupTitle(group.id, t)}</h3>
            {events.map((event) => {
              const checked = enabledSet.has(event.key)
              const switchId = `${id}-${event.key}`
              const exampleId = `${switchId}-example`
              const example = eventExample(event, hideNames, t)
              const stateWord = checked ? (broken ? t('notificationChannels.toggles.notSent') : t('notificationChannels.toggles.on')) : t('notificationChannels.toggles.off')
              return (
                <div key={event.key} className={`nc-msg${checked ? '' : ' is-off'}`}>
                  <label htmlFor={switchId} className="nc-msg-label">
                    <b>{eventLabel(event, t)}</b>
                  </label>
                  <p id={exampleId} className="nc-msg-example">{example}</p>
                  <div className="nc-sw">
                    <span className={`nc-sw-word${checked ? (broken ? ' is-bad' : ' is-on') : ' is-muted'}`}>
                      {stateWord}
                    </span>
                    <Switch
                      id={switchId}
                      checked={checked}
                      disabled={disabled}
                      aria-describedby={exampleId}
                      onCheckedChange={(next) => onToggleEvent(event.key, next)}
                    />
                  </div>
                </div>
              )
            })}
          </section>
        )
      })}

      <section className="nc-group" aria-labelledby={`${id}-privacy`}>
        <h3 id={`${id}-privacy`}>{t('notificationChannels.toggles.whatContains')}</h3>
        <div className={`nc-msg${hideNames ? ' is-off' : ''}`}>
          <label htmlFor={`${id}-include-names`} className="nc-msg-label">
            <b>{t('notificationChannels.toggles.includeNames')}</b>
          </label>
          <p id={`${id}-include-names-help`} className="nc-msg-example">
            {t('notificationChannels.toggles.includeNamesHelp')}
          </p>
          <div className="nc-sw">
            <span className={`nc-sw-word${hideNames ? ' is-muted' : ' is-on'}`}>
              {hideNames ? t('notificationChannels.toggles.off') : t('notificationChannels.toggles.on')}
            </span>
            <Switch
              id={`${id}-include-names`}
              checked={!hideNames}
              disabled={disabled}
              aria-describedby={`${id}-include-names-help`}
              onCheckedChange={(includeNames) => onToggleHideNames(!includeNames)}
            />
          </div>
        </div>
      </section>
    </div>
  )
}
