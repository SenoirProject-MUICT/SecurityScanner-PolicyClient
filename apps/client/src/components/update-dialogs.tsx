import { useEffect } from 'react'
import { UpdateDialog } from '@/components/update-dialog'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useStartPlatformUpdate } from '@/libs/platform/hooks'
import { APP_VERSION, isNewerVersion } from '@/libs/updates/version'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useUpdateUiStore } from '@/stores/update-ui-store'

const seenKey = 'policy-desk.seen-version'

/**
 * Hosts the update dialog (the "What's new" sheet has its own host) and shows what's new once after
 * an update. Draws nothing on the page itself: the sidebar card announces a new release.
 */
export function UpdateDialogs() {
  const { info } = useUpdateInfo()
  const { mutateAsync: startUpdate } = useStartPlatformUpdate()
  const isProd = useRuntimeModeStore((state) => state.isProd)
  const dialog = useUpdateUiStore((state) => state.dialog)
  const show = useUpdateUiStore((state) => state.show)
  const close = useUpdateUiStore((state) => state.close)

  useEffect(() => {
    if (!isProd) return
    const seen = window.localStorage.getItem(seenKey)
    window.localStorage.setItem(seenKey, APP_VERSION)
    if (seen && isNewerVersion(APP_VERSION, seen)) show('history')
  }, [isProd, show])

  return <>
    {info?.updateAvailable && <UpdateDialog info={info} start={startUpdate} open={dialog === 'update'} onOpenChange={(open) => { if (!open) close() }} />}
  </>
}
