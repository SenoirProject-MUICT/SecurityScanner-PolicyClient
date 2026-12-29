import { useTranslation } from 'react-i18next'
import { Search, SquarePen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSidebar } from '@/components/ui/sidebar'

type SidebarToolsProps = {
  onSearch: (fromDrawer: boolean) => void
  onSearchIntent: () => void
  /** Absent for a reviewer, whose sidebar has no way to create a policy. */
  onCreatePolicy?: () => void
}

/** Search and New policy sit together under the workspace: Search is an outline field, New policy a shared ghost icon button. */
export function SidebarTools({ onSearch, onSearchIntent, onCreatePolicy }: SidebarToolsProps) {
  const { t } = useTranslation()
  const { state, isMobile } = useSidebar()
  const rail = state === 'collapsed' && !isMobile
  const shortcut = isMacPlatform() ? '⌘K' : 'Ctrl K'

  return <div className="shell-tools">
    <Tooltip disabled={!rail}>
      <TooltipTrigger render={<button type="button" className="shell-search" aria-label={t('shell.searchAria')} onClick={() => onSearch(isMobile)} onPointerEnter={onSearchIntent} onFocus={onSearchIntent} />}>
        <Search aria-hidden="true" strokeWidth={1.75} />
        <span className="shell-search-label">{t('shell.search')}</span>
        {!isMobile && <kbd className="shell-kbd">{shortcut}</kbd>}
      </TooltipTrigger>
      <TooltipContent side="right" hidden={!rail}>{t('shell.search')}</TooltipContent>
    </Tooltip>
    {onCreatePolicy && <Tooltip disabled={isMobile}>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" className="shell-tool-button border-0 text-muted-foreground" aria-label={t('shell.newPolicy')} onClick={onCreatePolicy} />}>
        <SquarePen aria-hidden="true" strokeWidth={1.75} />
      </TooltipTrigger>
      <TooltipContent side={rail ? 'right' : 'bottom'} hidden={isMobile}>{t('shell.newPolicy')}</TooltipContent>
    </Tooltip>}
  </div>
}

/** The shortcut hint follows the keyboard the person is likely using, not the build machine. */
function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}
