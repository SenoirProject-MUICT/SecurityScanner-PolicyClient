import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useLocation, useNavigate } from 'react-router'
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, useSidebar } from '@/components/ui/sidebar'
import { SidebarBrand } from '@/components/shell/sidebar-brand'
import { SidebarNav } from '@/components/shell/sidebar-nav'
import { SidebarCards } from '@/components/shell/sidebar-cards'
import { ShellFooter, type FooterLayout } from '@/components/shell/shell-footer'
import { SidebarTools } from '@/components/shell/sidebar-tools'
import { SidebarHelp } from '@/components/shell/sidebar-help'
import { WorkspaceMenu } from '@/components/shell/workspace-menu-dialog'
import { useWorkspaceRole } from '@/libs/workspaces/hooks'
import { canCreatePolicy } from '@/libs/workspaces/permissions'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import type { WorkspaceOption } from '@/libs/workspaces/types'

type AppSidebarProps = {
  workspaceId: string
  workspaceName: string
  workspaces: WorkspaceOption[]
  onSelectWorkspace: (workspaceId: string) => void
  onSearch: (fromDrawer: boolean) => void
  onSearchIntent: () => void
}

/**
 * The app shell's sidebar: which product, which workspace, where you can go, and who you are,
 * in that order. Each block is its own file so page work does not collide with it.
 */
export function AppSidebar({ workspaceId, workspaceName, workspaces, onSelectWorkspace, onSearch, onSearchIntent }: AppSidebarProps) {
  const { t } = useTranslation()
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const { isMobile, openMobile, setOpenMobile, state } = useSidebar()
  const layout: FooterLayout = isMobile ? 'drawer' : state === 'collapsed' ? 'rail' : 'expanded'
  const { role } = useWorkspaceRole()
  // A reviewer never creates, so the tool is absent rather than disabled.
  const canCreate = canCreatePolicy(role)
  // On phones the sidebar is a drawer over the page, so it has to close once you've gone somewhere.
  useEffect(() => { setOpenMobile(false) }, [pathname, setOpenMobile])

  // Toasts draw above the drawer at the bottom, over the footer. A long-lived toast would block
  // that corner, so clear them each time the drawer opens.
  useEffect(() => { if (isMobile && openMobile) toast.dismiss() }, [isMobile, openMobile])

  function openSearch() {
    setOpenMobile(false)
    onSearch(isMobile)
  }

  // The Policies page owns the editor; ?new=1 asks it to open.
  function createPolicy() {
    const policiesPath = withWorkspaceId('/policies', workspaceId)
    const params = new URLSearchParams(pathname === policiesPath ? search : '')
    params.set('new', '1')
    setOpenMobile(false)
    navigate(`${policiesPath}?${params}`)
  }

  return <Sidebar collapsible="icon" className="app-sidebar">
    <SidebarHeader className="app-sidebar-header">
      <SidebarBrand workspaceId={workspaceId} />
      <WorkspaceMenu
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        workspaces={workspaces}
        onSelectWorkspace={onSelectWorkspace}
        onCloseDrawer={() => setOpenMobile(false)}
      />
      <SidebarTools onSearch={openSearch} onSearchIntent={onSearchIntent} onCreatePolicy={canCreate ? createPolicy : undefined} />
    </SidebarHeader>
    <SidebarContent className="app-sidebar-content">
      <nav aria-label={t('nav.main')}>
        <SidebarNav workspaceId={workspaceId} />
      </nav>
    </SidebarContent>
    <SidebarFooter className="app-sidebar-footer">
      <SidebarCards layout={layout} onCloseDrawer={() => setOpenMobile(false)} />
      {/* Phones get this row in the workspace menu instead. */}
      {!isMobile && <SidebarHelp />}
      <ShellFooter layout={layout} workspaceId={workspaceId} onCloseDrawer={() => setOpenMobile(false)} />
    </SidebarFooter>
  </Sidebar>
}
