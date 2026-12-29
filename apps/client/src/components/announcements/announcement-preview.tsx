import { Megaphone } from 'lucide-react'
import { formatShortDateTime } from '@/libs/format'
import type { Announcement, AnnouncementLevel } from '@/libs/announcements/types'
import { AnnouncementContent } from './announcement-content'
import { AnnouncementIllustration } from './announcement-illustration'

type Props = {
  level: AnnouncementLevel
  headline: string
  details: string
  linkUrl: string
  endsAt: string
  author: string
  scope: Announcement['scope']
}

/** What the announcement will look like inside Zentra, matching the reader's note or window. */
export function AnnouncementPreview({ level, headline, details, linkUrl, endsAt, author, scope }: Props) {
  const title = headline.trim() || 'Your headline'
  const content = {
    scope,
    createdByName: author,
    details,
    linkUrl: linkUrl.trim() || null,
    endsAt,
  }
  const until = endsAt && Number.isFinite(Date.parse(endsAt))
    ? `, until ${formatShortDateTime(endsAt)}`
    : ''

  if (level === 'important') return <section className="announcement-preview" aria-label="Preview">
    <h3>In Zentra</h3>
    <div className="announcement-preview-frame">
      <div className="announcement-preview-strip">
        <span className="announcement-level"><Megaphone aria-hidden="true" />Important</span>
        <p className="announcement-preview-strip-text"><strong>{title}</strong><span>{author}{until}</span></p>
        <span className="announcement-preview-read">Read</span>
      </div>
      <div className="announcement-preview-window">
        <div className="announcement-preview-win">
          <AnnouncementIllustration className="announcement-preview-illo" />
          <h4>{title}</h4>
          <AnnouncementContent item={content} />
          <span className="announcement-preview-go">I have read this</span>
        </div>
      </div>
    </div>
  </section>

  return <section className="announcement-preview" aria-label="Preview">
    <h3>In Zentra</h3>
    <div className="announcement-preview-frame">
      <div className="announcement-preview-note">
        <AnnouncementIllustration className="announcement-preview-illo" />
        <div className="announcement-preview-note-body">
          <h4>{title}</h4>
          <AnnouncementContent item={content} />
          <div className="announcement-preview-actions">
            <span className="announcement-preview-button is-secondary">Read more</span>
            <span className="announcement-preview-button">Got it</span>
          </div>
        </div>
      </div>
    </div>
  </section>
}
