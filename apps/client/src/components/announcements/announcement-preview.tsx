import { useTranslation } from 'react-i18next'
import { Megaphone } from 'lucide-react'
import { BrandMark } from '@/components/brand-logo'
import { ChannelLogo } from '@/components/notification-channels/channel-logos'
import { formatHourMinute, formatShortDateTime } from '@/libs/format'
import { announcementLink } from '@/libs/announcements/selection'
import type { Announcement, AnnouncementLevel } from '@/libs/announcements/types'
import { CHANNEL_PROVIDER_LABEL, neutralizeMentionPreview } from '@/libs/notification-channels/events'
import type { ChannelProvider } from '@/libs/notification-channels/types'
import { AnnouncementContent } from './announcement-content'
import { AnnouncementIllustration } from './announcement-illustration'

type Props = {
  level: AnnouncementLevel
  headline: string
  details: string
  linkUrl: string
  startsAt?: string
  endsAt: string
  author: string
  scope: Announcement['scope']
  providers?: readonly ChannelProvider[]
}

function ChatAnnouncementPreview({
  provider,
  level,
  title,
  details,
  safeLink,
  author,
  clock,
}: {
  provider: ChannelProvider
  level: AnnouncementLevel
  title: string
  details: string
  safeLink: URL | null
  author: string
  clock: string
}) {
  const { t } = useTranslation('settings')
  const providerName = CHANNEL_PROVIDER_LABEL[provider]
  const intro = level === 'important'
    ? t('announcements.preview.chatImportant', { author })
    : t('announcements.preview.chatAnnouncement', { author })
  const bodyText = neutralizeMentionPreview(details.trim())

  return (
    <section className="announcement-preview-chat" aria-label={t('announcements.preview.inProvider', { provider: providerName })}>
      <h3 className="announcement-preview-chat-heading">
        <ChannelLogo provider={provider} size={16} />
        <span>{t('announcements.preview.inProvider', { provider: providerName })}</span>
      </h3>
      <div className={`nc-chat is-${provider}`}>
        <div className="nc-chat-msg">
          <span className="nc-chat-av" aria-hidden="true">
            <BrandMark />
          </span>
          <div className="nc-chat-body">
            <div className="nc-chat-name">
              <b>Zentra</b>
              <i>APP</i>
              <time>{clock}</time>
            </div>
            <p><strong>{intro}</strong></p>
            <p>{title}</p>
            {bodyText && <p>{bodyText}</p>}
            {safeLink && <p><a href={safeLink.href} target="_blank" rel="noopener noreferrer">{safeLink.href}</a></p>}
            <p><span className="announcement-chat-link">{t('announcements.preview.openInZentra')}</span></p>
          </div>
        </div>
      </div>
    </section>
  )
}

/** What the announcement will look like inside Zentra and in any selected Slack or Discord channels. */
export function AnnouncementPreview({
  level,
  headline,
  details,
  linkUrl,
  startsAt,
  endsAt,
  author,
  scope,
  providers = [],
}: Props) {
  const { t } = useTranslation('settings')
  const title = headline.trim() || t('announcements.preview.headlinePlaceholder')
  const safeLink = announcementLink(linkUrl.trim() || null)
  const content = {
    scope,
    createdByName: author,
    details,
    linkUrl: linkUrl.trim() || null,
    endsAt,
  }
  const until = endsAt && Number.isFinite(Date.parse(endsAt))
    ? t('announcements.preview.untilSuffix', { time: formatShortDateTime(endsAt) })
    : ''
  const clock = startsAt && Number.isFinite(Date.parse(startsAt))
    ? formatHourMinute(startsAt)
    : '09:00'

  return (
    <div className="announcement-preview-column">
      <section className="announcement-preview" aria-label={t('announcements.preview.preview')}>
        <h3>{t('announcements.preview.inZentra')}</h3>
        {level === 'important' ? (
          <div className="announcement-preview-frame">
            <div className="announcement-preview-strip">
              <span className="announcement-level"><Megaphone aria-hidden="true" />{t('announcements.preview.important')}</span>
              <p className="announcement-preview-strip-text"><strong>{title}</strong><span>{author}{until}</span></p>
              <span className="announcement-preview-read">{t('announcements.preview.read')}</span>
            </div>
            <div className="announcement-preview-window">
              <div className="announcement-preview-win">
                <AnnouncementIllustration className="announcement-preview-illo" />
                <h4>{title}</h4>
                <AnnouncementContent item={content} />
                <span className="announcement-preview-go">{t('announcements.preview.haveRead')}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="announcement-preview-frame">
            <div className="announcement-preview-note">
              <AnnouncementIllustration className="announcement-preview-illo" />
              <div className="announcement-preview-note-body">
                <h4>{title}</h4>
                <AnnouncementContent item={content} />
                <div className="announcement-preview-actions">
                  <span className="announcement-preview-button is-secondary">{t('announcements.preview.readMore')}</span>
                  <span className="announcement-preview-button">{t('announcements.preview.gotIt')}</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {providers.map((provider) => (
        <ChatAnnouncementPreview
          key={provider}
          provider={provider}
          level={level}
          title={title}
          details={details}
          safeLink={safeLink}
          author={author}
          clock={clock}
        />
      ))}
      {providers.length > 0 && (
        <p className="nc-chat-note">{t('announcements.preview.everyoneNote')}</p>
      )}
    </div>
  )
}
