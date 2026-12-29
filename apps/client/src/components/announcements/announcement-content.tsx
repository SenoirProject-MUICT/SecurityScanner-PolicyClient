import { useTranslation } from 'react-i18next'
import { CalendarDays, ExternalLink } from 'lucide-react'
import { formatShortDateTime } from '@/libs/format'
import { announcementLink } from '@/libs/announcements/selection'
import { getInitials } from '@/libs/utils'
import type { Announcement } from '@/libs/announcements/types'

type Content = Pick<Announcement, 'scope' | 'createdByName' | 'details' | 'linkUrl' | 'endsAt'>

export function AnnouncementContent({ item, showLink = true }: { item: Content; showLink?: boolean }) {
  const { t } = useTranslation('settings')
  const link = showLink ? announcementLink(item.linkUrl) : null
  return <>
    {item.details && <p className="announcement-text">{item.details}</p>}
    {link && <a className="announcement-link" href={`https://${link.host}${link.pathname}${link.search}${link.hash}`} target="_blank" rel="noopener noreferrer">{item.linkUrl} <ExternalLink aria-hidden="true" /><span className="sr-only">{t('announcements.content.opensNewTab')}</span></a>}
    <p className="announcement-meta">
      <span>
        <span className="announcement-avatar" aria-hidden="true">{getInitials(item.createdByName)}</span>
        <span><strong>{item.createdByName}</strong>, {item.scope === 'platform' ? t('announcements.content.platformOwner') : t('announcements.content.owner')}</span>
      </span>
      {item.endsAt && <span><CalendarDays aria-hidden="true" />{t('announcements.content.until', { time: formatShortDateTime(item.endsAt) })}</span>}
    </p>
  </>
}
