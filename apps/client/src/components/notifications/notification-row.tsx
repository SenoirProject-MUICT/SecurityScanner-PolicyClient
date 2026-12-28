import { Link } from 'react-router'
import { MoreHorizontal } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatMediumDateTime, relativeTimeShort } from '@/libs/format'
import { resolveLink, sourceLabel } from '@/libs/notifications/format'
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
  const unread = !item.readAt
  const href = resolveLink(item, workspaceId, withWorkspaceId)
  const text = <span className="ntf-text">
    <span className="ntf-title" title={item.title}>{unread && <span className="sr-only">Unread: </span>}{item.title}</span>
    {density === 'page' && item.body && <span className="ntf-body">{item.body}</span>}
    <span className="ntf-meta">{sourceLabel(item)} · <time dateTime={item.createdAt} title={formatMediumDateTime(item.createdAt)}>{relativeTimeShort(item.createdAt, now)}</time></span>
  </span>
  const dot = <span className="ntf-dot" aria-hidden="true" />

  return <li className="ntf-row" data-density={density} data-unread={unread || undefined}>
    {selectable
      ? <label className="ntf-link">
        <input type="checkbox" className="ntf-check" checked={Boolean(selected)} onChange={() => onToggle?.(item.id)} aria-label={`Select: ${item.title}`} />
        {dot}{text}
      </label>
      : href
        ? <Link className="ntf-link" to={href} onClick={() => onOpen(item)} onAuxClick={(event) => { if (event.button === 1) onSetRead(item, true) }}>{dot}{text}</Link>
        : <button type="button" className="ntf-link" onClick={() => onOpen(item)}>{dot}{text}</button>}
    {!selectable && <DropdownMenu>
      <DropdownMenuTrigger className="ntf-more" aria-label={`More actions for: ${item.title}`}><MoreHorizontal aria-hidden="true" strokeWidth={1.75} /></DropdownMenuTrigger>
      <DropdownMenuContent className="shell-menu" side="bottom" align="end" sideOffset={4}>
        <DropdownMenuItem className="shell-menu-row" onClick={() => onSetRead(item, unread)}>{unread ? 'Mark as read' : 'Mark as unread'}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
  </li>
}
