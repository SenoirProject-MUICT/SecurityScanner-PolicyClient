import type { ReactNode } from 'react'
import { useWorkspaceStore } from '@/stores/workspace-store'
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
  // Account settings and App settings live inside a workspace. On All workspaces they open the
  // last selected one (the default when nothing was selected); with no workspace at all they hide.
  const selected = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const target = workspaceId || selected
  const tools = <div className="shell-footer-tools">
    {notifications}
    <QuickSettings layout={layout} workspaceId={target} onNavigate={onCloseDrawer} />
  </div>
  const profile = <SidebarProfile layout={layout} workspaceId={target} onCloseDrawer={onCloseDrawer} />
  // In the rail the gear sits above the avatar, so Tab follows what is drawn.
  return <div className="shell-footer" data-layout={layout}>
    {layout === 'rail' ? <>{tools}{profile}</> : <>{profile}{tools}</>}
  </div>
}
