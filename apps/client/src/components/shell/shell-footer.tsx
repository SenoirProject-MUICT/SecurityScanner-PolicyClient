import type { ReactNode } from 'react'
import { QuickSettings } from '@/components/shell/quick-settings'
import { SidebarProfile } from '@/components/shell/sidebar-profile'

/**
 * expanded: desktop sidebar open · rail: desktop collapsed · drawer: phone sidebar sheet ·
 * bar: the All workspaces phone header.
 */
export type FooterLayout = 'expanded' | 'rail' | 'drawer' | 'bar'

type ShellFooterProps = {
  layout: FooterLayout
  workspaceId?: string
  onCloseDrawer?: () => void
  /** Reserved slot for the notification bell; nothing renders here until that feature passes one in. */
  notifications?: ReactNode
}

/**
 * The profile with its Quick settings gear. It does not read the sidebar context, so the
 * All workspaces page (which has no SidebarProvider) renders the same footer.
 */
export function ShellFooter({ layout, workspaceId, onCloseDrawer, notifications }: ShellFooterProps) {
  const tools = <div className="shell-footer-tools">
    {notifications}
    <QuickSettings layout={layout} workspaceId={workspaceId} onNavigate={onCloseDrawer} />
  </div>
  const profile = <SidebarProfile layout={layout} workspaceId={workspaceId} onCloseDrawer={onCloseDrawer} />
  // In the rail the gear sits above the avatar, so Tab follows what is drawn.
  return <div className="shell-footer" data-layout={layout}>
    {layout === 'rail' ? <>{tools}{profile}</> : <>{profile}{tools}</>}
  </div>
}
