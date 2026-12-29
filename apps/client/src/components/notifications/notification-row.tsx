import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { MoreHorizontal } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatMediumDateTime, relativeTimeShort } from '@/libs/format'
import { notificationCopy, resolveLink, sourceLabel } from '@/libs/notifications/format'
import type { AppNotification } from '@/libs/notifications/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

export type RowDensity = 'compact' | 'touch' | 'page'

type NotificationRowProps = {
  item: AppNotification
  density: RowDensity
  now: Date
  workspaceId: string
  /** Select mode on the history page: the row is a checkbox label instead of a link. */
  selectable?: boolean
  selected?: boolean
  onToggle?: (id: string) => void
  /** Open the item: it is marked read and the panel (if any) closes. */
  onOpen: (item: AppNotification) => void
  onSetRead: (item: AppNotification, read: boolean) => void
}

export function NotificationRow({ item, density, now, workspaceId, selectable, selected, onToggle, onOpen, onSetRead }: NotificationRowProps) {
  const { t, i18n } = useTranslation('errors')
  const language = i18n.language
  const unread = !item.readAt
  const copy = notificationCopy(item, language)
  const href = resolveLink(item, workspaceId, withWorkspaceId)
  const text = <span className="ntf-text">
    <span className="ntf-title" title={copy.title}>{unread && <span className="sr-only">{t('notifications.panel.unreadPrefix')}</span>}{copy.title}</span>
    {density === 'page' && copy.body && <span className="ntf-body">{copy.body}</span>}
    <span className="ntf-meta">{sourceLabel(item, language)} · <time dateTime={item.createdAt} title={formatMediumDateTime(item.createdAt)}>{relativeTimeShort(item.createdAt, now, language)}</time></span>
  </span>
  const dot = <span className="ntf-dot" aria-hidden="true" />

  return <li className="ntf-row" data-density={density} data-unread={unread || undefined}>
    {selectable
      ? <label className="ntf-link">
        <input type="checkbox" className="ntf-check" checked={Boolean(selected)} onChange={() => onToggle?.(item.id)} aria-label={t('notifications.panel.selectRow', { title: copy.title })} />
        {dot}{text}
      </label>
      : href
        ? <Link className="ntf-link" to={href} onClick={() => onOpen(item)} onAuxClick={(event) => { if (event.button === 1) onSetRead(item, true) }}>{dot}{text}</Link>
        : <button type="button" className="ntf-link" onClick={() => onOpen(item)}>{dot}{text}</button>}
    {!selectable && <DropdownMenu>
      <DropdownMenuTrigger className="ntf-more" aria-label={t('notifications.panel.moreActions', { title: copy.title })}><MoreHorizontal aria-hidden="true" strokeWidth={1.75} /></DropdownMenuTrigger>
      <DropdownMenuContent className="shell-menu" side="bottom" align="end" sideOffset={4}>
        <DropdownMenuItem className="shell-menu-row" onClick={() => onSetRead(item, unread)}>{unread ? t('notifications.panel.markAsRead') : t('notifications.panel.markAsUnread')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
  </li>
}
