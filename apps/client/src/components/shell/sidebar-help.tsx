import { ArrowUpRight, CircleHelp } from 'lucide-react'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { helpLinkProps } from '@/components/shell/help-link'

/** "Help" at the foot of the sidebar; an icon with a tooltip when the sidebar is collapsed. */
export function SidebarHelp() {
  return <SidebarMenu className="app-sidebar-help">
    <SidebarMenuItem>
      <SidebarMenuButton tooltip="Help" render={<a {...helpLinkProps} />}>
        <CircleHelp aria-hidden="true" strokeWidth={1.75} /><span>Help</span><ArrowUpRight className="ml-auto group-data-[collapsible=icon]:hidden" aria-hidden="true" strokeWidth={1.75} />
      </SidebarMenuButton>
    </SidebarMenuItem>
  </SidebarMenu>
}
