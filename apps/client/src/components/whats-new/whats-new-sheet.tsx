import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useWhatsNew } from '@/libs/releases/hooks'
import { useOpenSettings } from '@/components/shell/open-settings'
import { formatReleaseDate, releaseMeta, releaseTitle } from './highlights'
import { ReleaseBody } from './release-article'
import './whats-new.css'

/** The newest installed release as a short article. Opening it marks the release read. */
export function WhatsNewSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const isMobile = useIsMobile()
  const { data, unread, markRead } = useWhatsNew()
  const openSettings = useOpenSettings()
  const release = data?.releases[0]

  useEffect(() => {
    if (open && release && unread) markRead(release.version)
  }, [open, release, unread, markRead])

  const date = release ? formatReleaseDate(release.publishedAt) : ''
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isMobile ? 'bottom' : 'right'} className="release-sheet" showCloseButton={false}>
      {isMobile && <span className="release-sheet-handle" aria-hidden="true" data-sheet-grab="" />}
      <SheetHeader className="release-sheet-head">
        <SheetTitle className="release-title">{release ? releaseTitle(release) : 'What’s new'}</SheetTitle>
        <SheetDescription className="sr-only">{release ? `Version ${release.version}${date ? `, released ${date}` : ''}` : 'Release notes for this version.'}</SheetDescription>
        {release && <p className="release-meta" aria-hidden="true">{releaseMeta(release)}</p>}
      </SheetHeader>
      <div className="release-sheet-body">
        {release
          ? <article aria-label={releaseMeta(release)}><ReleaseBody release={release} /></article>
          : <p className="release-plain">{data?.checkError ?? 'No release notes are available here yet.'}</p>}
      </div>
      <SheetFooter className="release-sheet-foot">
        <Button type="button" variant="ghost" onClick={() => { onOpenChange(false); openSettings('whats-new') }}>See full changelog</Button>
        <Button type="button" onClick={() => onOpenChange(false)}>Got it</Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
