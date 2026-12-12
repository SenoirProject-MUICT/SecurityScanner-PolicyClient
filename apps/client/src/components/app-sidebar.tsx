import { useEffect, useState, type ReactElement } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { useTheme } from 'next-themes'
import { Building2, ChevronDown, LogOut, MailPlus, Search, SquarePen, UserRound, X, type LucideIcon } from 'lucide-react'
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuLinkItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AppVersionStatus } from '@/components/app-version-status'
import { navigationGroups, type NavigationGroup } from '@/constants/navigation'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import { useWorkspaceInvites } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { getInitials } from '@/libs/utils'
import './workspace-invite-list.css'

type AppSidebarProps = {
  workspaceId: string
  workspaceName: string
  workspaces: Array<{ id: string; name: string }>
  onSelectWorkspace: (workspaceId: string) => void
  onSearch: (fromDrawer: boolean) => void
  onSearchIntent: () => void
}

const closedSectionsKey = 'zentra-sidebar-closed'

export function AppSidebar({ workspaceId, workspaceName, workspaces, onSelectWorkspace, onSearch, onSearchIntent }: AppSidebarProps) {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const { state, isMobile, setOpenMobile } = useSidebar()
  const iconOnly = state === 'collapsed' && !isMobile
  const [closed, setClosed] = useState(readClosedSections)
  // On phones the sidebar is a drawer over the page, so it has to close once you've gone somewhere.
  useEffect(() => { setOpenMobile(false) }, [pathname, setOpenMobile])

  function toggleSection(id: string, open: boolean) {
    const next = open ? closed.filter((item) => item !== id) : [...closed, id]
    setClosed(next)
    window.localStorage.setItem(closedSectionsKey, JSON.stringify(next))
  }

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
    {isMobile && <div className="app-sidebar-drawer-bar">
      <button type="button" className="sidebar-action app-sidebar-close" aria-label="Close menu" onClick={() => setOpenMobile(false)}><X aria-hidden="true" strokeWidth={1.75} /></button>
    </div>}
    <SidebarHeader className="app-sidebar-header">
      <WorkspaceMenu workspaceId={workspaceId} workspaceName={workspaceName} workspaces={workspaces} onSelectWorkspace={onSelectWorkspace} />
      <HeaderAction label="Search policies" icon={Search} onClick={openSearch} onIntent={onSearchIntent} />
      <HeaderAction label="Create a policy" icon={SquarePen} className="is-primary" onClick={createPolicy} />
    </SidebarHeader>
    <SidebarContent className="app-sidebar-content">
      <nav aria-label="Main">
        {navigationGroups.map((group) => <Section key={group.id} group={group} workspaceId={workspaceId} iconOnly={iconOnly} open={iconOnly || !closed.includes(group.id)} onOpenChange={(open) => toggleSection(group.id, open)} />)}
      </nav>
    </SidebarContent>
    <SidebarFooter className="app-sidebar-footer">
      <AppVersionStatus />
    </SidebarFooter>
  </Sidebar>
}

function Section({ group, workspaceId, iconOnly, open, onOpenChange }: { group: NavigationGroup; workspaceId: string; iconOnly: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { setOpenMobile } = useSidebar()
  const items = <SidebarGroupContent>
    <SidebarMenu aria-label={group.label}>
      {group.items.map(({ to, label, end, icon: Icon }) => <SidebarMenuItem key={to}>
        <SidebarMenuButton tooltip={label} render={<NavLink to={withWorkspaceId(to, workspaceId)} end={end} onClick={() => setOpenMobile(false)} />}>
          <Icon aria-hidden="true" strokeWidth={1.75} /><span>{label}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>)}
    </SidebarMenu>
  </SidebarGroupContent>

  if (!group.label) return <SidebarGroup className="app-sidebar-group">{items}</SidebarGroup>
  return <Collapsible open={open} onOpenChange={onOpenChange} render={<SidebarGroup className="app-sidebar-group" />}>
    {!iconOnly && <SidebarGroupLabel render={<CollapsibleTrigger />}>{group.label}<ChevronDown aria-hidden="true" /></SidebarGroupLabel>}
    <CollapsibleContent>{items}</CollapsibleContent>
  </Collapsible>
}

function HeaderAction({ label, icon: Icon, className = '', onClick, onIntent }: { label: string; icon: LucideIcon; className?: string; onClick: () => void; onIntent?: () => void }) {
  const { state, isMobile } = useSidebar()
  return <Tooltip disabled={isMobile}>
    <TooltipTrigger render={<button type="button" className={`sidebar-action ${className}`} aria-label={label} onClick={onClick} onPointerEnter={onIntent} onFocus={onIntent} />}>
      <Icon aria-hidden="true" strokeWidth={1.75} />
    </TooltipTrigger>
    <TooltipContent side={state === 'collapsed' ? 'right' : 'bottom'} hidden={isMobile}>{label}</TooltipContent>
  </Tooltip>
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

/** Switching workspaces and managing the account share one menu, at the top of the sidebar. */
function WorkspaceMenu({ workspaceId, workspaceName, workspaces, onSelectWorkspace }: Pick<AppSidebarProps, 'workspaceId' | 'workspaceName' | 'workspaces' | 'onSelectWorkspace'>) {
  const { user } = useAuth()
  const { signOut } = useAuthMutations()
  const { invites } = useWorkspaceInvites()
  const inviteCount = invites.length
  const navigate = useNavigate()
  const { setOpenMobile } = useSidebar()
  const { theme, setTheme } = useTheme()

  async function handleSignOut() { await signOut(); navigate('/login', { replace: true }) }

  return <DropdownMenu>
    <CollapsedTooltip label={workspaceName}>
      <DropdownMenuTrigger className="sidebar-workspace" aria-label={`Workspace menu, currently ${workspaceName}${inviteCount ? `, ${inviteCount} pending ${inviteCount === 1 ? 'invitation' : 'invitations'}` : ''}`}>
        <span className="sidebar-workspace-tile" aria-hidden="true">{getInitials(workspaceName)}</span>
        <span className="sidebar-workspace-current">{workspaceName}</span>
        {inviteCount > 0 && <span className="sidebar-invite-dot" aria-hidden="true">{inviteCount > 9 ? '9+' : inviteCount}</span>}
        <ChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
    </CollapsedTooltip>
    <DropdownMenuContent className="sidebar-workspace-menu">
      <DropdownMenuGroup>
        <DropdownMenuLabel className="sidebar-account">
          <strong>{user?.name ?? 'Account'}</strong>
          <span>{user?.email}</span>
        </DropdownMenuLabel>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={workspaceId} onValueChange={onSelectWorkspace}>
          {workspaces.map((workspace) => <DropdownMenuRadioItem key={workspace.id} value={workspace.id} closeOnClick>
            <span className="sidebar-workspace-tile" aria-hidden="true">{getInitials(workspace.name)}</span>
            <span className="sidebar-workspace-option">{workspace.name}</span>
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      {inviteCount > 0 && <DropdownMenuLinkItem closeOnClick render={<NavLink to="/" />} onClick={() => setOpenMobile(false)}><MailPlus aria-hidden="true" />Pending invitations<span className="sidebar-invite-count" aria-hidden="true">{inviteCount}</span><span className="sr-only"> {inviteCount}</span></DropdownMenuLinkItem>}
      <DropdownMenuLinkItem closeOnClick render={<NavLink to="/" />} onClick={() => setOpenMobile(false)}><Building2 aria-hidden="true" />Manage workspaces</DropdownMenuLinkItem>
      <DropdownMenuSeparator />
      <DropdownMenuLinkItem closeOnClick render={<NavLink to={withWorkspaceId('/settings', workspaceId)} />} onClick={() => setOpenMobile(false)}><UserRound aria-hidden="true" />Account settings</DropdownMenuLinkItem>
      <DropdownMenuGroup>
        <DropdownMenuLabel>Appearance</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={(value) => setTheme(value)}>
          <DropdownMenuRadioItem value="light" closeOnClick={false}>Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark" closeOnClick={false}>Dark</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system" closeOnClick={false}>System</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => void handleSignOut()}><LogOut aria-hidden="true" />Sign out</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}

function readClosedSections(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(closedSectionsKey) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] }
}
