import { useState, type ReactNode } from 'react'
import { NavLink } from 'react-router'
import { ArrowUpRight, Check, ChevronsUpDown, CircleHelp, History, KeyRound, LayoutGrid, Mail, Settings, UserPlus } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { bannerIcon } from '@/libs/picture'
import { helpLinkProps } from '@/components/shell/help-link'
import { SheetGrab } from '@/components/shell/sheet-grab'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSidebar } from '@/components/ui/sidebar'
import { InviteDialog } from '@/components/workspace/invite-dialog'
import { useWorkspaceInvites, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import { canManageApiKeys, canManageMembers, roleLabels } from '@/libs/workspaces/permissions'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWhatsNew } from '@/libs/releases/hooks'
import { WhatsNewStatus } from '@/components/whats-new/whats-new-status'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import type { WorkspaceOption } from '@/libs/workspaces/types'
import { displayWorkspaceName } from '@/libs/workspaces'

type WorkspaceMenuProps = {
  workspaceId: string
  workspaceName: string
  workspaces: WorkspaceOption[]
  onSelectWorkspace: (workspaceId: string) => void
  /** Closes the phone drawer; sheets and dialogs open above it. */
  onCloseDrawer: () => void
}

/**
 * Which workspace you are in, with its own actions. Separate from the profile menu, which is
 * personal. Desktop anchors a popover to the trigger; phones open the same content as a sheet.
 */
export function WorkspaceMenu({ workspaceId, workspaceName, workspaces, onSelectWorkspace, onCloseDrawer }: WorkspaceMenuProps) {
  const { state, isMobile } = useSidebar()
  const { invites } = useWorkspaceInvites()
  const { members, invite, isMutating } = useWorkspaceMembers()
  const [open, setOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [query, setQuery] = useState('')
  const current = workspaces.find((workspace) => workspace.id === workspaceId)
  const role = current?.role ? roleLabels[current.role] : 'Member'
  const meta = `${role}${members.length ? ` · ${members.length} ${members.length === 1 ? 'member' : 'members'}` : ''}`
  const inviteCount = invites.length
  // Inviting and opening settings belong to the owner; nobody else sees either entry.
  const canInvite = canManageMembers(current?.role)
  const canAccessApiKeys = canManageApiKeys(current?.role)
  const rail = state === 'collapsed' && !isMobile
  const { info, canManageUpdates } = useUpdateInfo()
  const showUpdateUi = useUpdateUiStore((store) => store.show)
  const available = Boolean(canManageUpdates && info?.updateAvailable)
  const { unread } = useWhatsNew()

  function changeOpen(next: boolean) {
    setOpen(next)
    if (!next) setQuery('')
  }

  function selectWorkspace(nextId: string) {
    if (nextId === workspaceId) { setOpen(false); return }
    onSelectWorkspace(nextId)
    setOpen(false)
  }

  function startInvite() {
    setOpen(false)
    setInviteOpen(true)
  }

  function openWhatsNew() {
    setOpen(false)
    if (isMobile) onCloseDrawer()
    showUpdateUi(available && !unread ? 'update' : 'history')
  }

  function closeDrawer() {
    if (isMobile) onCloseDrawer()
  }

  const triggerCopy = <>
    <Avatar name={workspaceName} src={current && bannerIcon(current)} shape="workspace" size={32} />
    <span className="shell-workspace-copy">
      <strong className="shell-workspace-name" title={workspaceName}>{workspaceName}</strong>
      <span className="shell-workspace-meta">{meta}</span>
    </span>
    {inviteCount > 0 && <span className="shell-invite-pill" aria-hidden="true">{inviteCount > 9 ? '9+' : inviteCount}</span>}
    <ChevronsUpDown className="shell-chevron" aria-hidden="true" strokeWidth={1.75} />
  </>
  const triggerLabel = `Workspace menu, currently ${workspaceName}${inviteCount ? `, ${inviteCount} pending ${inviteCount === 1 ? 'invitation' : 'invitations'}` : ''}`

  const shared = {
    workspaceId, workspaceName, current, meta, workspaces, query, setQuery, inviteCount, canInvite, canAccessApiKeys,
    selectWorkspace, startInvite, closeDrawer, openWhatsNew, available, unread,
  }

  if (isMobile) return <>
    <button type="button" className="shell-workspace-trigger" aria-label={triggerLabel} aria-haspopup="menu" aria-expanded={open} onClick={() => changeOpen(true)}>
      {triggerCopy}
    </button>
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="shell-menu-sheet">
        <SheetHeader className="sr-only">
          <SheetTitle>Workspace menu</SheetTitle>
          <SheetDescription>Switch workspace, open its settings, or invite people.</SheetDescription>
        </SheetHeader>
        <SheetGrab onDismiss={() => changeOpen(false)} />
        <MobileWorkspaceMenu {...shared} />
      </SheetContent>
    </Sheet>
    <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} workspaceName={workspaceName} busy={isMutating} invite={invite} />
  </>

  return <>
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <Tooltip disabled={!rail}>
        <TooltipTrigger render={<DropdownMenuTrigger className="shell-workspace-trigger" aria-label={triggerLabel} />}>
          {triggerCopy}
        </TooltipTrigger>
        <TooltipContent side="right" hidden={!rail}>{workspaceName}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent className="shell-menu shell-workspace-menu" side="bottom" align="start" sideOffset={4}>
        <WorkspaceMenuHeader name={workspaceName} meta={meta} bannerUrl={current && bannerIcon(current)} action={canInvite && <DropdownMenuItem className="shell-menu-icon-action" aria-label="Invite people" title="Invite people" onClick={startInvite}>
          <UserPlus aria-hidden="true" strokeWidth={1.75} />
        </DropdownMenuItem>} />
        <DropdownMenuSeparator />
        {canInvite && <DropdownMenuLinkItem className="shell-menu-row" closeOnClick render={<NavLink to={withWorkspaceId('/workspace-management?section=general', workspaceId)} onClick={closeDrawer} />}>
          <Settings aria-hidden="true" strokeWidth={1.75} />Settings
        </DropdownMenuLinkItem>}
        <DropdownMenuItem className={`shell-menu-row${unread ? ' is-unread' : ''}`} onClick={openWhatsNew}>
          <History aria-hidden="true" strokeWidth={1.75} />What’s new
          <WhatsNewStatus unread={unread} updateAvailable={available} />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="shell-menu-label">Switch workspace</DropdownMenuLabel>
          <WorkspaceFilter many={workspaces.length > 6} query={query} setQuery={setQuery} onPickFirst={() => { const first = filter(workspaces, query)[0]; if (first) selectWorkspace(first.id) }} />
          <DropdownMenuRadioGroup value={workspaceId} onValueChange={selectWorkspace}>
            {filter(workspaces, query).map((workspace) => <DropdownMenuRadioItem key={workspace.id} value={workspace.id} closeOnClick className="shell-workspace-row">
              <Avatar name={workspace.name} src={bannerIcon(workspace)} shape="workspace" size={24} />
              <span className="shell-workspace-option" title={displayWorkspaceName(workspace.name)}>{displayWorkspaceName(workspace.name)}</span>
            </DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
          {workspaces.length > 6 && filter(workspaces, query).length === 0 && <p className="shell-menu-empty">No workspaces match “{query}”</p>}
        </DropdownMenuGroup>
        {inviteCount > 0 && <DropdownMenuLinkItem className="shell-menu-row" closeOnClick render={<NavLink to="/" onClick={closeDrawer} />}>
          <Mail aria-hidden="true" strokeWidth={1.75} />Invitations<span className="shell-menu-end" aria-hidden="true">{inviteCount}</span>
        </DropdownMenuLinkItem>}
        <DropdownMenuSeparator />
        {canAccessApiKeys && <DropdownMenuLinkItem className="shell-menu-row" closeOnClick render={<NavLink to={withWorkspaceId('/api-keys', workspaceId)} onClick={closeDrawer} />}>
          <KeyRound aria-hidden="true" strokeWidth={1.75} />API keys
        </DropdownMenuLinkItem>}
        <DropdownMenuLinkItem className="shell-menu-row" closeOnClick render={<NavLink to="/" onClick={closeDrawer} />}>
          <LayoutGrid aria-hidden="true" strokeWidth={1.75} />All workspaces
        </DropdownMenuLinkItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} workspaceName={workspaceName} busy={isMutating} invite={invite} />
  </>
}

type SharedProps = {
  workspaceId: string
  workspaceName: string
  current?: WorkspaceOption
  meta: string
  workspaces: WorkspaceOption[]
  query: string
  setQuery: (value: string) => void
  inviteCount: number
  canInvite: boolean
  canAccessApiKeys: boolean
  selectWorkspace: (workspaceId: string) => void
  startInvite: () => void
  closeDrawer: () => void
  openWhatsNew: () => void
  available: boolean
  unread: string | null
}

function WorkspaceMenuHeader({ name, meta, bannerUrl, action }: { name: string; meta: string; bannerUrl?: string | null; action?: ReactNode }) {
  return <div className="shell-menu-header">
    <Avatar name={name} src={bannerUrl} shape="workspace" size={40} />
    <span className="shell-menu-header-copy">
      <strong title={name}>{name}</strong>
      <span>{meta}</span>
    </span>
    {action}
  </div>
}

function WorkspaceFilter({ many, query, setQuery, onPickFirst }: { many: boolean; query: string; setQuery: (value: string) => void; onPickFirst: () => void }) {
  if (!many) return null
  return <input
    className="shell-menu-filter"
    type="search"
    aria-label="Find a workspace"
    placeholder="Find a workspace…"
    autoFocus
    value={query}
    onChange={(event) => setQuery(event.target.value)}
    onKeyDown={(event) => {
      if (event.key === 'Enter') { event.preventDefault(); onPickFirst(); return }
      if (event.key !== 'ArrowDown') return
      event.preventDefault()
      document.querySelector<HTMLElement>('.shell-workspace-menu [role="menuitemradio"]')?.focus()
    }}
  />
}

function MobileWorkspaceMenu({ workspaceId, workspaceName, current, meta, workspaces, query, setQuery, inviteCount, canInvite, canAccessApiKeys, selectWorkspace, startInvite, closeDrawer, openWhatsNew, available, unread }: SharedProps) {
  const rows = filter(workspaces, query)
  return <div className="shell-sheet-body">
    <WorkspaceMenuHeader name={workspaceName} meta={meta} bannerUrl={current && bannerIcon(current)} action={canInvite && <button type="button" className="shell-menu-icon-action" aria-label="Invite people" onClick={startInvite}><UserPlus aria-hidden="true" strokeWidth={1.75} /></button>} />
    <div className="shell-menu-divider" />
    {canInvite && <>
      <NavLink className="shell-sheet-row" to={withWorkspaceId('/workspace-management?section=general', workspaceId)} onClick={closeDrawer}>
        <Settings aria-hidden="true" strokeWidth={1.75} />Settings
      </NavLink>
    </>}
    <button type="button" className={`shell-sheet-row${unread ? ' is-unread' : ''}`} onClick={openWhatsNew}>
      <History aria-hidden="true" strokeWidth={1.75} />What’s new
      <WhatsNewStatus unread={unread} updateAvailable={available} />
    </button>
    <a className="shell-sheet-row" {...helpLinkProps} onClick={closeDrawer}>
      <CircleHelp aria-hidden="true" strokeWidth={1.75} />Help<ArrowUpRight className="shell-menu-end" aria-hidden="true" strokeWidth={1.75} />
    </a>
    <div className="shell-menu-divider" />
    <p className="shell-menu-label">Switch workspace</p>
    <WorkspaceFilter many={workspaces.length > 6} query={query} setQuery={setQuery} onPickFirst={() => { const first = rows[0]; if (first) { selectWorkspace(first.id); closeDrawer() } }} />
    <div className="shell-sheet-list" role="group" aria-label="Switch workspace">
      {rows.map((workspace) => <button key={workspace.id} type="button" className="shell-sheet-row" aria-current={workspace.id === workspaceId ? 'true' : undefined} onClick={() => { selectWorkspace(workspace.id); closeDrawer() }}>
        <Avatar name={workspace.name} src={bannerIcon(workspace)} shape="workspace" size={24} />
        <span className="shell-workspace-option" title={displayWorkspaceName(workspace.name)}>{displayWorkspaceName(workspace.name)}</span>
        {workspace.id === workspaceId && <Check className="shell-check" aria-hidden="true" strokeWidth={1.75} />}
      </button>)}
    </div>
    {workspaces.length > 6 && rows.length === 0 && <p className="shell-menu-empty">No workspaces match “{query}”</p>}
    {inviteCount > 0 && <NavLink className="shell-sheet-row" to="/" onClick={closeDrawer}>
      <Mail aria-hidden="true" strokeWidth={1.75} />Invitations<span className="shell-menu-end" aria-hidden="true">{inviteCount}</span>
    </NavLink>}
    <div className="shell-menu-divider" />
    {canAccessApiKeys && <NavLink className="shell-sheet-row" to={withWorkspaceId('/api-keys', workspaceId)} onClick={closeDrawer}>
      <KeyRound aria-hidden="true" strokeWidth={1.75} />API keys
    </NavLink>}
    <NavLink className="shell-sheet-row" to="/" onClick={closeDrawer}>
      <LayoutGrid aria-hidden="true" strokeWidth={1.75} />All workspaces
    </NavLink>
  </div>
}

function filter(workspaces: WorkspaceOption[], query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) return workspaces
  return workspaces.filter((workspace) => workspace.name.toLowerCase().includes(needle))
}
