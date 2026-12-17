import { useWorkspaceStore } from '@/stores/workspace-store'
import { NotificationBell } from '@/components/notifications/notification-bell'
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
  /** Hide the bell where the surrounding layout carries it elsewhere (the phone drawer: the top bar has it). */
  bell?: boolean
}

/**
 * The profile with its Quick settings gear. It does not read the sidebar context, so the
 * All workspaces page (which has no SidebarProvider) renders the same footer.
 */
export function ShellFooter({ layout, workspaceId, onCloseDrawer, bell = layout !== 'drawer' }: ShellFooterProps) {
  // The bell's "View all" opens the history page of a workspace. On All workspaces that is the
  // last selected one (the default when nothing was selected); with no workspace at all it hides.
  const selected = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const target = workspaceId || selected
  const tools = <div className="shell-footer-tools">
    {bell && <NotificationBell layout={layout} workspaceId={target} />}
    <QuickSettings layout={layout} onNavigate={onCloseDrawer} />
  </div>
  const profile = <SidebarProfile layout={layout} onCloseDrawer={onCloseDrawer} />
  // In the rail the gear sits above the avatar, so Tab follows what is drawn.
  return <div className="shell-footer" data-layout={layout}>
    {layout === 'rail' ? <>{tools}{profile}</> : <>{profile}{tools}</>}
  </div>
}
