import { useEffect, useState } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { AppWindow, ChevronsUpDown, History, LogOut, UserRound } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { SheetGrab } from '@/components/shell/sheet-grab'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuGroup,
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
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

const appearance = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
] as const

/** The person, at the bottom of the sidebar, with the menu that belongs to them. */
export function SidebarProfile({ workspaceId, onCloseDrawer }: { workspaceId: string; onCloseDrawer: () => void }) {
  const { user } = useAuth()
  const { signOut } = useAuthMutations()
  const { state, isMobile, openMobile } = useSidebar()
  const { theme, setTheme } = useTheme()
  const { info, canManageUpdates } = useUpdateInfo()
  const show = useUpdateUiStore((store) => store.show)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const rail = state === 'collapsed' && !isMobile
  const available = canManageUpdates && info?.updateAvailable ? info.latest : null
  const name = user?.name ?? 'Your account'
  const email = user?.email ?? ''

  // Toasts draw above the drawer at the bottom, over this trigger. The update notice is infinite;
  // any long-lived toast would block the same corner. Clear them each time the drawer opens.
  useEffect(() => { if (isMobile && openMobile) toast.dismiss() }, [isMobile, openMobile])

  async function handleSignOut() {
    setOpen(false)
    await signOut()
    navigate('/login', { replace: true })
  }

  function openWhatsNew() {
    setOpen(false)
    if (isMobile) onCloseDrawer()
    show(available ? 'update' : 'history')
  }

  const triggerCopy = !user
    ? <>
      {!rail && <span className="shell-profile-copy"><span className="shell-skeleton shell-skeleton-line" /></span>}
      <span className={`shell-skeleton shell-skeleton-avatar${rail ? '' : ' ml-auto'}`} />
    </>
    : <>
      <Avatar name={name} src={user.avatarUrl} size={32} />
      {!rail && <span className="shell-profile-copy">
        <strong title={name}>{name}</strong>
        <span title={email}>{email}</span>
      </span>}
      {!rail && <ChevronsUpDown className="shell-chevron" aria-hidden="true" strokeWidth={1.75} />}
    </>
  const triggerLabel = `Account menu, ${name}`

  if (isMobile) return <>
    <button type="button" className="shell-profile-trigger" aria-label={triggerLabel} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
      {triggerCopy}
    </button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="shell-menu-sheet">
        <SheetHeader className="sr-only"><SheetTitle>Account menu</SheetTitle><SheetDescription>Your profile, settings and sign out.</SheetDescription></SheetHeader>
        <SheetGrab onDismiss={() => setOpen(false)} />
        <div className="shell-sheet-body">
          {user && <ProfileHeader name={name} email={email} src={user.avatarUrl} />}
          <div className="shell-menu-divider" />
          <NavLink className="shell-sheet-row" to={withWorkspaceId('/settings', workspaceId)} onClick={onCloseDrawer}><UserRound aria-hidden="true" strokeWidth={1.75} />Account settings</NavLink>
          <NavLink className="shell-sheet-row" to={withWorkspaceId('/app-settings', workspaceId)} onClick={onCloseDrawer}><AppWindow aria-hidden="true" strokeWidth={1.75} />App settings</NavLink>
          <div className="shell-menu-divider" />
          <p className="shell-menu-label">Appearance</p>
          <div className="shell-sheet-list" role="radiogroup" aria-label="Appearance">
            {appearance.map((option) => <button key={option.value} type="button" role="radio" aria-checked={(theme ?? 'system') === option.value} className="shell-sheet-row" onClick={() => setTheme(option.value)}>
              {option.label}{((theme ?? 'system') === option.value) && <span className="shell-menu-end">Selected</span>}
            </button>)}
          </div>
          <div className="shell-menu-divider" />
          <button type="button" className="shell-sheet-row" onClick={openWhatsNew}>
            <History aria-hidden="true" strokeWidth={1.75} />What’s new
            <span className={`shell-menu-end${available ? ' is-warning' : ''}`}>{available ? 'Update available' : APP_BUILD_LABEL}</span>
          </button>
          <div className="shell-menu-divider" />
          <button type="button" className="shell-sheet-row" onClick={() => void handleSignOut()}><LogOut aria-hidden="true" strokeWidth={1.75} />Sign out</button>
        </div>
      </SheetContent>
    </Sheet>
  </>

  return <>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip disabled={!rail}>
        <TooltipTrigger render={<DropdownMenuTrigger className="shell-profile-trigger" aria-label={triggerLabel} />}>{triggerCopy}</TooltipTrigger>
        <TooltipContent side="right" hidden={!rail}>{name}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent className="shell-menu shell-profile-menu" side="right" align="end" sideOffset={8}>
        <ProfileHeader name={name} email={email} src={user?.avatarUrl} />
        <DropdownMenuSeparator />
        <DropdownMenuLinkItem className="shell-menu-row" closeOnClick render={<NavLink to={withWorkspaceId('/settings', workspaceId)} />}><UserRound aria-hidden="true" strokeWidth={1.75} />Account settings</DropdownMenuLinkItem>
        <DropdownMenuLinkItem className="shell-menu-row" closeOnClick render={<NavLink to={withWorkspaceId('/app-settings', workspaceId)} />}><AppWindow aria-hidden="true" strokeWidth={1.75} />App settings</DropdownMenuLinkItem>
        <DropdownMenuGroup>
          <DropdownMenuLabel className="shell-menu-label">Appearance</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={(value) => setTheme(value)}>
            {appearance.map((option) => <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick={false}>{option.label}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuItem className="shell-menu-row" onClick={openWhatsNew}>
          <History aria-hidden="true" strokeWidth={1.75} />What’s new
          <span className={`shell-menu-end${available ? ' is-warning' : ''}`}>{available ? 'Update available' : APP_BUILD_LABEL}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="shell-menu-row" onClick={() => void handleSignOut()}><LogOut aria-hidden="true" strokeWidth={1.75} />Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>
}

function ProfileHeader({ name, email, src }: { name: string; email: string; src?: string | null }) {
  return <div className="shell-menu-header">
    <Avatar name={name} src={src} size={40} />
    <span className="shell-menu-header-copy">
      <strong title={name}>{name}</strong>
      <span title={email}>{email}</span>
    </span>
  </div>
}
