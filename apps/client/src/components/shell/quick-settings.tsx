import { useRef, useState } from 'react'
import { useTheme } from 'next-themes'
import { History, Monitor, Moon, Settings2, Sun } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useOpenSettings } from '@/components/shell/open-settings'
import { UnreadDot } from '@/components/whats-new/unread-dot'
import { WhatsNewStatus } from '@/components/whats-new/whats-new-status'
import { useWhatsNew } from '@/libs/releases/hooks'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import type { FooterLayout } from '@/components/shell/shell-footer'

const appearance = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
] as const

type QuickSettingsProps = { layout: FooterLayout; onNavigate?: () => void }

/** The gear beside the profile: Appearance and Settings, one click away. It is on every page, so it carries the one unread dot. */
export function QuickSettings({ layout, onNavigate }: QuickSettingsProps) {
  const { theme, setTheme } = useTheme()
  const openSettings = useOpenSettings()
  const { unread } = useWhatsNew()
  const showUpdateUi = useUpdateUiStore((store) => store.show)
  const trigger = useRef<HTMLButtonElement>(null)
  const touch = layout === 'drawer' || layout === 'bar'
  const [open, setOpen] = useState(false)

  return <DropdownMenu open={open} onOpenChange={setOpen}>
    {/* The tooltip stays out of the way while the menu is open, so Escape closes the menu first. */}
    <Tooltip disabled={touch || open}>
      <TooltipTrigger render={<DropdownMenuTrigger ref={trigger} className="shell-icon-button" data-touch={touch || undefined} aria-label="Quick settings" aria-describedby={unread ? 'gear-unread-note' : undefined} />}>
        <Settings2 aria-hidden="true" strokeWidth={1.75} />
        {unread && <UnreadDot />}
      </TooltipTrigger>
      <TooltipContent side={layout === 'rail' ? 'right' : 'top'} hidden={touch}>Quick settings</TooltipContent>
    </Tooltip>
    <DropdownMenuContent className="shell-menu shell-quick-menu" aria-label="Quick settings" side={layout === 'rail' ? 'right' : 'top'} align="end" sideOffset={8}>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="shell-menu-label">Appearance</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={(value) => setTheme(value)}>
          {appearance.map(({ value, label, Icon }) => <DropdownMenuRadioItem key={value} value={value} closeOnClick>
            <Icon aria-hidden="true" strokeWidth={1.75} />{label}
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      {unread && <DropdownMenuItem className="shell-menu-row" onClick={() => { onNavigate?.(); showUpdateUi('history') }}>
        <History aria-hidden="true" strokeWidth={1.75} />What’s new
        <WhatsNewStatus unread={unread} updateAvailable={false} />
      </DropdownMenuItem>}
      <DropdownMenuItem className="shell-menu-row" onClick={() => { onNavigate?.(); openSettings(undefined, trigger.current) }}>
        <Settings2 aria-hidden="true" strokeWidth={1.75} />Settings
      </DropdownMenuItem>
    </DropdownMenuContent>
  {unread && <span id="gear-unread-note" className="sr-only">New release notes</span>}
  </DropdownMenu>
}
