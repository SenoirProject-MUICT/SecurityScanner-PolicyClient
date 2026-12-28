import { Clock, Megaphone } from 'lucide-react'
import { formatShortDateTime } from '@/libs/format'
import { announcementLink } from '@/libs/announcements/selection'
import type { Announcement } from '@/libs/announcements/types'

type Content = Pick<Announcement, 'scope' | 'createdByName' | 'details' | 'linkUrl' | 'endsAt'>

export function announcementSource(item: Pick<Announcement, 'scope' | 'createdByName'>) {
  return `${item.createdByName}, ${item.scope === 'platform' ? 'platform owner' : 'owner'}`
}

export function AnnouncementContent({ item, showLink = true }: { item: Content; showLink?: boolean }) {
  const link = showLink ? announcementLink(item.linkUrl) : null
  return <>
    {item.details && <p className="announcement-text">{item.details}</p>}
    {link && <a className="announcement-link" href={link} target="_blank" rel="noopener noreferrer">{link}<span className="sr-only"> (opens in a new tab)</span></a>}
    <p className="announcement-meta">
      <span><Megaphone aria-hidden="true" />{announcementSource(item)}</span>
      {item.endsAt && <span><Clock aria-hidden="true" />Until {formatShortDateTime(item.endsAt)}</span>}
    </p>
  </>
}
