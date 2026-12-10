import { useEffect } from 'react'
import { toast } from 'sonner'
import { BrandMark } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'
import { useSidebar } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { APP_BUILD_LABEL } from '@/libs/updates/version'
import { useUpdateUiStore } from '@/stores/update-ui-store'
import './updates.css'

/**
 * The running version, for everyone, in the sidebar footer. Admins also see when an update is
 * available. Self-contained: it can be placed anywhere inside the sidebar.
 */
export function AppVersionStatus() {
  const { info, isAdmin } = useUpdateInfo()
  const show = useUpdateUiStore((state) => state.show)
  const { state, isMobile, setOpenMobile } = useSidebar()
  const available = isAdmin && info?.updateAvailable ? info.latest : null
  const collapsed = state === 'collapsed' && !isMobile
  const name = available ? `Version ${APP_BUILD_LABEL}. Update available: v${available.version}` : `Version ${APP_BUILD_LABEL}. What’s new`

  // On phones this appears with the drawer, where the notice would cover it and says nothing more.
  useEffect(() => {
    if (isMobile) toast.dismiss('app-update')
  }, [isMobile])

  function openDialog() {
    // On phones the sidebar is a drawer, which would sit over the dialog.
    setOpenMobile(false)
    show(available ? 'update' : 'history')
  }

  return <Tooltip disabled={!collapsed}>
    <TooltipTrigger render={<button type="button" className="app-version" aria-label={name} onClick={openDialog} />}>
      <BrandMark className="app-version-mark" />
      <span className="app-version-text">{BRAND.name} {APP_BUILD_LABEL}</span>
      {available && <><span className="app-version-dot" aria-hidden="true" /><span className="app-version-hint">Update available</span></>}
    </TooltipTrigger>
    <TooltipContent side="right" hidden={!collapsed}>{available ? `${APP_BUILD_LABEL} · Update available` : APP_BUILD_LABEL}</TooltipContent>
  </Tooltip>
}
