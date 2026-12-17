import { PlainState } from '../plain-state'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'

export default function NotificationsSection() {
  return <>
    <SectionHeader section={sectionById('notifications')} />
    <PlainState title="Notification settings are on their way" body="When the notification bell arrives, this is where you choose what Zentra tells you about." />
  </>
}
