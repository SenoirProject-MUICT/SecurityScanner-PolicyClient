import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ReleaseList } from '@/components/release-list'
import { useVersionHistory } from '@/libs/updates/hooks'
import { APP_BUILD_LABEL, APP_VERSION } from '@/libs/updates/version'
import './updates.css'

export function VersionHistoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { history, isLoading, isError } = useVersionHistory(open)
  const releases = history?.releases ?? []
  const message = isLoading ? 'Loading release notes…'
    : releases.length ? history?.checkError
    : history?.checkError ?? (isError || !history?.enabled ? 'Release notes are not available here.' : 'No release has been published yet.')

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="update-dialog sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>What’s new</DialogTitle>
        <DialogDescription>You are using {APP_BUILD_LABEL}.</DialogDescription>
      </DialogHeader>
      {message && <p className="release-empty" role="status">{message}</p>}
      {releases.length > 0 && <section aria-label="Release notes" className="update-changes" tabIndex={0}><ReleaseList releases={releases} installed={APP_VERSION} /></section>}
      {history?.releasesUrl && <a className="update-link" href={history.releasesUrl} target="_blank" rel="noopener noreferrer">All releases on GitHub</a>}
    </DialogContent>
  </Dialog>
}
