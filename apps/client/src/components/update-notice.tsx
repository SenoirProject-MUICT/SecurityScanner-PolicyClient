import { useState } from 'react'
import { ArrowUpCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { UpdateDialog } from '@/components/update-dialog'
import { useUpdateInfo } from '@/libs/updates/hooks'

const dismissedKey = 'policy-desk.update-dismissed'

/** Shown to workspace admins above the page when a newer release exists. */
export function UpdateNotice() {
  const { info, workspaceId, isAdmin } = useUpdateInfo()
  const [open, setOpen] = useState(false)
  const [dismissed, setDismissed] = useState(() => window.localStorage.getItem(dismissedKey))
  const release = info?.latest
  if (!isAdmin || !info?.updateAvailable || !release || dismissed === release.tag) return null

  function dismiss(tag: string) {
    window.localStorage.setItem(dismissedKey, tag)
    setDismissed(tag)
  }

  return <>
    <div className="update-notice" role="status">
      <ArrowUpCircle aria-hidden="true" />
      <p><strong>Update available:</strong> v{info.currentVersion} → v{release.version}</p>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>View update</Button>
      <Button size="icon-sm" variant="ghost" aria-label={`Hide the notice for v${release.version}`} title="Hide until the next release" onClick={() => dismiss(release.tag)}><X /></Button>
    </div>
    <UpdateDialog info={info} workspaceId={workspaceId} open={open} onOpenChange={setOpen} />
  </>
}
