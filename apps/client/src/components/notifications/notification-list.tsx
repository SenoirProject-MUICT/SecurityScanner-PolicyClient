import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { dayGroup } from '@/libs/format'
import type { AppNotification } from '@/libs/notifications/types'
import { NotificationRow, type RowDensity } from './notification-row'

type NotificationListProps = Omit<React.ComponentProps<typeof NotificationRow>, 'item' | 'selected'> & {
  items: AppNotification[]
  density: RowDensity
  selected?: Set<string>
}

/** One stream, newest first, split by day with plain labels: no dividers and no boxes. */
export function NotificationList({ items, selected, ...row }: NotificationListProps) {
  const { i18n } = useTranslation('errors')
  const language = i18n.language
  const prefix = useId()
  const groups: Array<{ label: string; items: AppNotification[] }> = []
  for (const item of items) {
    const label = dayGroup(item.createdAt, row.now, language)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.items.push(item)
    else groups.push({ label, items: [item] })
  }
  return <div className="ntf-list">
    {groups.map((group) => <section key={group.label}>
      <h3 className="ntf-group" id={`${prefix}-${group.label}`}>{group.label}</h3>
      <ul aria-labelledby={`${prefix}-${group.label}`}>
        {group.items.map((item) => <NotificationRow key={item.id} item={item} selected={selected?.has(item.id)} {...row} />)}
      </ul>
    </section>)}
  </div>
}
