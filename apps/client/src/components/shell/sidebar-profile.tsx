import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useNavigate } from 'react-router'
import { ChevronsUpDown, LogOut, UserRound } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { SheetGrab } from '@/components/shell/sheet-grab'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { FooterLayout } from '@/components/shell/shell-footer'
import { useAuth } from '@/stores/auth-store'
import { useAuthMutations } from '@/libs/auth/hooks'
import { useOpenSettings } from '@/components/shell/open-settings'
import { SetupGuideRestoreItem, SetupGuideRestoreSheetRow } from '@/components/shell/setup-guide-restore'

/** The person, at the bottom of the sidebar, with the menu that belongs to them. */
export function SidebarProfile({ layout, onCloseDrawer }: { layout: FooterLayout; onCloseDrawer?: () => void }) {
  const { t } = useTranslation()
  const { user } = useAuth()
  const { signOut } = useAuthMutations()
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const rail = layout === 'rail'
  // The phone header has room for the avatar only.
  const compact = rail || layout === 'bar'
  const isMobile = layout === 'drawer' || layout === 'bar'
  const name = user?.name ?? t('shell.yourAccount')
  const email = user?.email ?? ''

  async function handleSignOut() {
    setOpen(false)
    try { await signOut() }
    catch (cause) { toast.error(t('shell.signOutError'), { description: cause instanceof Error ? cause.message : t('shell.signOutErrorFallback') }); return }
    navigate('/login', { replace: true })
  }

  const triggerCopy = !user
    ? <>
      {!compact && <span className="shell-profile-copy"><span className="shell-skeleton shell-skeleton-line" /></span>}
      <span className={`shell-skeleton shell-skeleton-avatar${compact ? '' : ' ml-auto'}`} />
    </>
    : <>
      <Avatar name={name} src={user.avatarUrl} size={32} />
      {!compact && <span className="shell-profile-copy">
        <strong title={name}>{name}</strong>
        <span title={email}>{email}</span>
      </span>}
      {!compact && <ChevronsUpDown className="shell-chevron" aria-hidden="true" strokeWidth={1.75} />}
    </>
  const triggerLabel = t('shell.accountMenuTrigger', { name })

  if (isMobile) return <>
    <button ref={trigger} type="button" className="shell-profile-trigger" data-layout={layout} aria-label={triggerLabel} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
      {triggerCopy}
    </button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="shell-menu-sheet">
        <SheetHeader className="sr-only"><SheetTitle>{t('shell.accountMenu')}</SheetTitle><SheetDescription>{t('shell.accountMenuDescription')}</SheetDescription></SheetHeader>
        <SheetGrab onDismiss={() => setOpen(false)} />
        <div className="shell-sheet-body">
          {user && <ProfileHeader name={name} email={email} src={user.avatarUrl} />}
          <div className="shell-menu-divider" />
          <button type="button" className="shell-sheet-row" onClick={() => { setOpen(false); onCloseDrawer?.(); openSettings('account', trigger.current) }}><UserRound aria-hidden="true" strokeWidth={1.75} />{t('shell.account')}</button>
          <div className="shell-menu-divider" />
          <SetupGuideRestoreSheetRow onDone={() => setOpen(false)} />
          <button type="button" className="shell-sheet-row" onClick={() => void handleSignOut()}><LogOut aria-hidden="true" strokeWidth={1.75} />{t('shell.signOut')}</button>
        </div>
      </SheetContent>
    </Sheet>
  </>

  return <>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip disabled={!rail}>
        <TooltipTrigger render={<DropdownMenuTrigger ref={trigger} className="shell-profile-trigger" aria-label={triggerLabel} />}>{triggerCopy}</TooltipTrigger>
        <TooltipContent side="right" hidden={!rail}>{name}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent className="shell-menu shell-profile-menu" side="right" align="end" sideOffset={8}>
        <ProfileHeader name={name} email={email} src={user?.avatarUrl} />
        <DropdownMenuSeparator />
        <DropdownMenuItem className="shell-menu-row" onClick={() => openSettings('account', trigger.current)}><UserRound aria-hidden="true" strokeWidth={1.75} />{t('shell.account')}</DropdownMenuItem>
        <SetupGuideRestoreItem />
        <DropdownMenuSeparator />
        <DropdownMenuItem className="shell-menu-row" onClick={() => void handleSignOut()}><LogOut aria-hidden="true" strokeWidth={1.75} />{t('shell.signOut')}</DropdownMenuItem>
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
