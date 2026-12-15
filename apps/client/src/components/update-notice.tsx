import { useEffect } from 'react'
import { toast } from 'sonner'
import { UpdateDialog } from '@/components/update-dialog'
import { VersionHistoryDialog } from '@/components/version-history-dialog'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { APP_VERSION, isNewerVersion } from '@/libs/updates/version'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import { PHONE_LAYOUT_QUERY } from '@/libs/hooks/use-mobile'

const announcedKey = 'policy-desk.update-announced'
const seenKey = 'policy-desk.seen-version'

/**
 * Hosts the update and "What's new" dialogs, announces each new release to admins once, and shows
 * what's new once after an update. Draws nothing on the page itself; the sidebar shows the version.
 */
export function UpdateNotice() {
  const { info, workspaceId, canManageUpdates } = useUpdateInfo()
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const dialog = useUpdateUiStore((state) => state.dialog)
  const show = useUpdateUiStore((state) => state.show)
  const close = useUpdateUiStore((state) => state.close)
  const available = canManageUpdates && info?.updateAvailable ? info.latest?.tag : undefined
  const current = info?.currentVersion

  useEffect(() => {
    // Once per release, remembered in this browser. Toasts are announced politely and leave focus alone.
    if (!available || window.localStorage.getItem(announcedKey) === available) return
    window.localStorage.setItem(announcedKey, available)
    // At the bottom, where it does not cover the menu button or a page's main actions.
    toast.info('Update available', {
      id: 'app-update', description: `v${current} → ${available}`, duration: Infinity, closeButton: true,
      position: window.matchMedia(PHONE_LAYOUT_QUERY).matches ? 'bottom-center' : 'bottom-right',
      action: { label: 'View update', onClick: () => show('update') },
    })
  }, [available, current, show])

  // Once someone is looking at the release, the notice has done its job. This also keeps it off the
  // progress screen.
  useEffect(() => {
    if (dialog) toast.dismiss('app-update')
  }, [dialog])

  useEffect(() => {
    if (!isProd) return
    const seen = window.localStorage.getItem(seenKey)
    window.localStorage.setItem(seenKey, APP_VERSION)
    if (seen && isNewerVersion(APP_VERSION, seen)) show('history')
  }, [isProd, show])

  return <>
    {info?.updateAvailable && <UpdateDialog info={info} workspaceId={workspaceId} open={dialog === 'update'} onOpenChange={(open) => { if (!open) close() }} />}
    <VersionHistoryDialog open={dialog === 'history'} onOpenChange={(open) => { if (!open) close() }} />
  </>
}
