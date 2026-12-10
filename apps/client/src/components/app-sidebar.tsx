import { useEffect, useRef, type ReactElement } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { Building2, ChevronsUpDown, LogOut, UserRound } from 'lucide-react'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '@/components/ui/select'
import { ThemeToggle } from '@/components/theme-toggle'
import { BrandLogo, BrandMark } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'
import { navigationGroups } from '@/constants/navigation'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

type AppSidebarProps = {
  workspaceId: string
  workspaceName: string
  workspaces: Array<{ id: string; name: string }>
  onSelectWorkspace: (workspaceId: string) => void
}

export function AppSidebar({ workspaceId, workspaceName, workspaces, onSelectWorkspace }: AppSidebarProps) {
  const pathname = useLocation().pathname
  const { setOpenMobile } = useSidebar()
  // On phones the sidebar is a drawer over the page, so it has to close once you've gone somewhere.
  useEffect(() => { setOpenMobile(false) }, [pathname, setOpenMobile])

  return <Sidebar collapsible="icon" className="app-sidebar">
    <SidebarHeader className="app-sidebar-header">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton className="app-sidebar-brand" size="lg" tooltip={BRAND.name} render={<NavLink to="/" />}>
            <BrandLogo className="sidebar-brand-full" /><BrandMark className="sidebar-brand-mark" />
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <Select value={workspaceId || null} onValueChange={(value) => { if (value) onSelectWorkspace(value) }}>
        <CollapsedTooltip label={workspaceName}>
          <SelectTrigger className="sidebar-workspace-select" aria-label={`Switch workspace, currently ${workspaceName}`}>
            <span className="sidebar-workspace-tile" aria-hidden="true">{getInitials(workspaceName)}</span>
            <span className="sidebar-workspace-current">{workspaceName}</span>
          </SelectTrigger>
        </CollapsedTooltip>
        <SelectContent align="start" className="sidebar-workspace-options">
          <SelectGroup>
            <SelectLabel>Switch workspace</SelectLabel>
            {workspaces.map((workspace) => <SelectItem key={workspace.id} value={workspace.id}>{workspace.name}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </SidebarHeader>
    <SidebarContent className="app-sidebar-content">
      <nav aria-label="Main">
        {navigationGroups.map((group) => <SidebarGroup key={group.id} className="app-sidebar-group">
          {group.label && <SidebarGroupLabel id={`sidebar-group-${group.id}`}>{group.label}</SidebarGroupLabel>}
          <SidebarGroupContent>
            <SidebarMenu aria-labelledby={group.label ? `sidebar-group-${group.id}` : undefined}>
              {group.items.map(({ to, label, end, icon: Icon }) => <SidebarMenuItem key={to}>
                <SidebarMenuButton tooltip={label} render={<NavLink to={withWorkspaceId(to, workspaceId)} end={end} />}>
                  <Icon aria-hidden="true" /><span>{label}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>)}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>)}
      </nav>
    </SidebarContent>
    <SidebarFooter className="app-sidebar-footer">
      {/* Reserved for the app version / update indicator. Keep it empty (no whitespace) until that component is placed here. */}
      <div className="app-sidebar-meta"></div>
      <AccountMenu workspaceId={workspaceId} />
    </SidebarFooter>
  </Sidebar>
}

/** Names a control that has shrunk to a picture because the sidebar is collapsed. */
function CollapsedTooltip({ label, children }: { label: string; children: ReactElement }) {
  const { state, isMobile } = useSidebar()
  const disabled = state !== 'collapsed' || isMobile
  return <Tooltip disabled={disabled}>
    <TooltipTrigger render={children} />
    <TooltipContent side="right" hidden={disabled}>{label}</TooltipContent>
  </Tooltip>
}

function AccountMenu({ workspaceId }: { workspaceId: string }) {
  const menuRef = useRef<HTMLDetailsElement>(null)
  const { user } = useAuth()
  const { signOut } = useAuthMutations()
  const navigate = useNavigate()
  const { setOpenMobile } = useSidebar()
  const name = user?.name ?? 'Account'
  const email = user?.email ?? ''

  useEffect(() => {
    function closeMenu(event: PointerEvent) { if (!menuRef.current?.contains(event.target as Node)) menuRef.current?.removeAttribute('open') }
    function closeOnEscape(event: KeyboardEvent) { if (event.key === 'Escape') menuRef.current?.removeAttribute('open') }
    document.addEventListener('pointerdown', closeMenu)
    document.addEventListener('keydown', closeOnEscape)
    return () => { document.removeEventListener('pointerdown', closeMenu); document.removeEventListener('keydown', closeOnEscape) }
  }, [])

  // Hand focus back to the trigger; hiding the focused item would drop it on the page.
  function closeMenu() { menuRef.current?.querySelector('summary')?.focus(); menuRef.current?.removeAttribute('open') }
  function followLink() { closeMenu(); setOpenMobile(false) }
  async function handleSignOut() { await signOut(); navigate('/login', { replace: true }) }

  return <details
    ref={menuRef}
    className="profile-menu"
    onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.removeAttribute('open') }}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !menuRef.current?.open) return
      // On phones this menu sits inside the drawer: one Escape closes the menu only.
      event.stopPropagation()
      closeMenu()
    }}
  >
    <CollapsedTooltip label={name}>
      <summary className="profile-trigger" aria-label="Open profile menu">
        <span className="user-avatar">{getInitials(name)}</span>
        <span className="profile-trigger-copy"><strong>{name}</strong><small>{email}</small></span>
        <ChevronsUpDown className="profile-chevron" aria-hidden="true" />
      </summary>
    </CollapsedTooltip>
    <div className="profile-popover">
      <div className="profile-menu-heading"><span className="user-avatar">{getInitials(name)}</span><span><strong>{name}</strong><small>{email}</small></span></div>
      <div className="profile-menu-divider" />
      <NavLink to="/" className="profile-menu-item" onClick={followLink}><Building2 aria-hidden="true" />Manage workspaces</NavLink>
      <NavLink to={withWorkspaceId('/settings', workspaceId)} className="profile-menu-item" onClick={followLink}><UserRound aria-hidden="true" />Account settings</NavLink>
      <ThemeToggle />
      <div className="profile-menu-divider" />
      <button type="button" className="profile-menu-item profile-signout" onClick={() => void handleSignOut()}><LogOut aria-hidden="true" />Sign out</button>
    </div>
  </details>
}

function getInitials(value: string) { return value.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('') }
