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
  const { state, isMobile } = useSidebar()
  const rail = state === 'collapsed' && !isMobile
  const shortcut = isMacPlatform() ? '⌘K' : 'Ctrl K'

  return <div className="shell-tools">
    <Tooltip disabled={!rail}>
      <TooltipTrigger render={<button type="button" className="shell-search" aria-label="Search policies" onClick={() => onSearch(isMobile)} onPointerEnter={onSearchIntent} onFocus={onSearchIntent} />}>
        <Search aria-hidden="true" strokeWidth={1.75} />
        <span className="shell-search-label">Search</span>
        {!isMobile && <kbd className="shell-kbd">{shortcut}</kbd>}
      </TooltipTrigger>
      <TooltipContent side="right" hidden={!rail}>Search</TooltipContent>
    </Tooltip>
    {onCreatePolicy && <Tooltip disabled={isMobile}>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" className="shell-tool-button border-0 text-muted-foreground" aria-label="New policy" onClick={onCreatePolicy} />}>
        <SquarePen aria-hidden="true" strokeWidth={1.75} />
      </TooltipTrigger>
      <TooltipContent side={rail ? 'right' : 'bottom'} hidden={isMobile}>New policy</TooltipContent>
    </Tooltip>}
  </div>
}

/** The shortcut hint follows the keyboard the person is likely using, not the build machine. */
function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}
