import { useTranslation } from 'react-i18next'
import { ListChecks } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useSetupGuideRecord, useSetupProgress } from '@/libs/shell-cards/use-setup-guide'

/**
 * "Show setup guide" in the profile menu, only while setup is unfinished and the guide is hidden.
 * The check that setup is unfinished asks the server, so it only runs once the guide is hidden.
 */
function useCanRestore() {
  const guide = useSetupGuideRecord()
  return { guide, show: guide.restorable }
}

function RestoreRow({ children }: { children: (restore: () => void) => React.ReactNode }) {
  const { guide } = useCanRestore()
  const progress = useSetupProgress()
  if (progress.loading || progress.failed || progress.stage === 'done') return null
  return <>{children(guide.turnOn)}</>
}

export function SetupGuideRestoreItem() {
  const { t } = useTranslation()
  const { show } = useCanRestore()
  if (!show) return null
  return <RestoreRow>{(restore) => <DropdownMenuItem className="shell-menu-row" onClick={restore}><ListChecks aria-hidden="true" strokeWidth={1.75} />{t('shell.showSetupGuide')}</DropdownMenuItem>}</RestoreRow>
}

export function SetupGuideRestoreSheetRow({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const { show } = useCanRestore()
  if (!show) return null
  return <RestoreRow>{(restore) => <>
    <button type="button" className="shell-sheet-row" onClick={() => { restore(); onDone() }}><ListChecks aria-hidden="true" strokeWidth={1.75} />{t('shell.showSetupGuide')}</button>
    <div className="shell-menu-divider" />
  </>}</RestoreRow>
}
