import { useUpdateUiStore } from '@/stores/update-ui-store'
import { WhatsNewSheet } from './whats-new-sheet'

/** Mounted once for every page (including All workspaces), so any "What's new" entry can open the sheet. */
export function WhatsNewHost() {
  const dialog = useUpdateUiStore((state) => state.dialog)
  const close = useUpdateUiStore((state) => state.close)
  return <WhatsNewSheet open={dialog === 'history'} onOpenChange={(open) => { if (!open) close() }} />
}
