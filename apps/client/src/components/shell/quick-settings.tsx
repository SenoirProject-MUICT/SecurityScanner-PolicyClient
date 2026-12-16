import { useState } from 'react'
import { useTheme } from 'next-themes'
import { AppWindow, Monitor, Moon, Settings, Sun } from 'lucide-react'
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
import { useOpenAppSettings } from '@/components/shell/open-app-settings'
import type { FooterLayout } from '@/components/shell/shell-footer'

const appearance = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
] as const

type QuickSettingsProps = { layout: FooterLayout; /** Empty when the person has no workspace to open settings in. */ workspaceId?: string; onNavigate?: () => void }

/** The gear beside the profile: Appearance and App settings, one click away. */
export function QuickSettings({ layout, workspaceId, onNavigate }: QuickSettingsProps) {
  const { theme, setTheme } = useTheme()
  const openAppSettings = useOpenAppSettings(workspaceId)
  const touch = layout === 'drawer' || layout === 'bar'
  const [open, setOpen] = useState(false)

  return <DropdownMenu open={open} onOpenChange={setOpen}>
    {/* The tooltip stays out of the way while the menu is open, so Escape closes the menu first. */}
    <Tooltip disabled={touch || open}>
      <TooltipTrigger render={<DropdownMenuTrigger className="shell-icon-button" data-touch={touch || undefined} aria-label="Quick settings" />}>
        <Settings aria-hidden="true" strokeWidth={1.75} />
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
      {workspaceId && <>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="shell-menu-row" onClick={() => { onNavigate?.(); openAppSettings() }}>
          <AppWindow aria-hidden="true" strokeWidth={1.75} />App settings
        </DropdownMenuItem>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>
}
