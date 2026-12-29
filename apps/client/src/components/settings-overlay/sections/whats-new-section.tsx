import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useWhatsNew } from '@/libs/releases/hooks'
import type { WhatsNewRelease } from '@/libs/releases/api'
import { APP_VERSION } from '@/libs/updates/version'
import { ReleaseBody } from '@/components/whats-new/release-article'
import { formatReleaseDate, releaseTitle } from '@/components/whats-new/highlights'
import { PlainState } from '../plain-state'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import '@/components/whats-new/whats-new.css'
import '@/components/settings/settings-button.css'

export default function WhatsNewSection() {
  const { t } = useTranslation('settings')
  const { data, unread, isLoading, isError, refetch, isFetching, markRead } = useWhatsNew()
  const section = sectionById('whats-new')
  const releases = useMemo(() => data?.releases ?? [], [data])

  // Visiting this section reads the newest release.
  useEffect(() => { if (unread && releases[0]) markRead(releases[0].version) }, [unread, releases, markRead])

  const retry = (label: string) => <Button type="button" variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" disabled={isFetching} onClick={() => void refetch()}>{label}</Button>
  return <>
    <SectionHeader section={section} />
    <p className="so-lede">{t('whatsNewSection.onVersion', { version: APP_VERSION })}{data?.releasesUrl && <> · <a className="so-link" href={data.releasesUrl} target="_blank" rel="noopener noreferrer">{t('whatsNewSection.allReleases')}</a></>}</p>
    {isLoading
      ? <div className="so-skeleton" aria-busy="true"><span className="sr-only">{t('whatsNewSection.loading')}</span><i /><i /><i /><i /></div>
      : !releases.length
        ? isError || data?.checkError
          ? <PlainState title={t('whatsNewSection.cantLoad')} body={<>{data?.checkError ?? t('whatsNewSection.unavailable')} {t('whatsNewSection.checkConnection')}</>} action={retry(t('whatsNewSection.tryAgain'))} />
          : <PlainState title={t('whatsNewSection.noNotes')} body={t('whatsNewSection.nothingPublished')} action={retry(t('whatsNewSection.checkAgain'))} />
        : <>
            {data?.checkError && <p className="so-warning-line">{t('whatsNewSection.cantReachGithub')} <span>{t('whatsNewSection.showingSaved')}</span> {retry(t('whatsNewSection.tryAgain'))}</p>}
            <div className="so-releases">
              {releases.map((release, index) => <ReleaseEntry key={release.version} release={release} first={index === 0} unread={unread === release.version} />)}
            </div>
          </>}
  </>
}

function ReleaseEntry({ release, first, unread }: { release: WhatsNewRelease; first: boolean; unread: boolean }) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(first)
  const date = formatReleaseDate(release.publishedAt)
  const meta = `v${release.version}${release.version === APP_VERSION ? ` · ${t('whatsNewSection.installed')}` : ''}${date ? ` · ${date}` : ''}`
  return <article className="so-release" aria-label={t('whatsNewSection.versionAria', { version: release.version })}>
    <Collapsible open={open} onOpenChange={setOpen}>
      <h3>{releaseTitle(release)}{unread && <span className="so-new">{t('whatsNewSection.new')}</span>}</h3>
      <p className="so-release-meta">{meta}</p>
      <CollapsibleContent><div className="so-release-body"><ReleaseBody release={release} /></div></CollapsibleContent>
      {!first && <CollapsibleTrigger className="so-show-notes">{open ? t('whatsNewSection.hideNotes') : t('whatsNewSection.showNotes')}<ChevronDown aria-hidden="true" strokeWidth={1.75} data-open={open || undefined} /></CollapsibleTrigger>}
    </Collapsible>
  </article>
}
