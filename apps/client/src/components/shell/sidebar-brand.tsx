import { NavLink } from 'react-router'
import { X } from 'lucide-react'
import { BrandLogo, BrandMark } from '@/components/brand-logo'
import { useSidebar } from '@/components/ui/sidebar'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

/** The product mark, alone at the top of the sidebar. On phones it shares its row with Close. */
export function SidebarBrand({ workspaceId }: { workspaceId: string }) {
  const { state, isMobile, setOpenMobile } = useSidebar()
  const rail = state === 'collapsed' && !isMobile
  return <div className="shell-brand">
    <NavLink to={withWorkspaceId('/', workspaceId)} className="shell-brand-link" aria-label="Zentra, go to Overview">
      {rail ? <BrandMark className="shell-brand-mark" /> : <BrandLogo className="shell-brand-logo" />}
    </NavLink>
    {isMobile && <button type="button" className="sidebar-action app-sidebar-close" aria-label="Close menu" onClick={() => setOpenMobile(false)}><X aria-hidden="true" strokeWidth={1.75} /></button>}
  </div>
}
