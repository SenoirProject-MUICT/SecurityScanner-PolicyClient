import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, useLocation, useNavigate, useNavigation, useOutlet } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { AppSidebar } from '@/components/shell/sidebar'
import { navigationGroups } from '@/constants/navigation'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useWorkspaceSearch } from '@/components/workspace-search'
import { Search } from 'lucide-react'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { NotificationBell } from '@/components/notifications/notification-bell'
import { WorkspaceAnnouncements } from '@/components/announcements/workspace-announcements'
import { MaintenanceBanner } from '@/components/maintenance/maintenance-banner'
import { UpdateAttentionDot } from '@/components/shell/update-attention-dot'
import { UpdateDialogs } from '@/components/update-dialogs'
import { WorkspaceMfaGate } from '@/components/two-step/workspace-mfa-gate'
import { OfferBanner } from '@/components/ownership/offer-banner'
import { GithubFirstEntryPrompt } from '@/components/github/first-entry-prompt'
import { toast } from 'sonner'
import { ScrollArea } from '@/components/ui/scroll-area'
import { BreadcrumbTrailProvider } from '@/components/breadcrumb-trail'
import { useBreadcrumbTrail } from '@/libs/hooks/page-breadcrumb'
import { displayWorkspaceName } from '@/libs/workspaces'

export function AppShell() {
  return <BreadcrumbTrailProvider><AppLayout /></BreadcrumbTrailProvider>
}

function AppLayout() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigationState = useNavigation().state
  const outlet = useOutlet()
  const reduceMotion = useReducedMotion()
  const navigate = useNavigate()
  const { workspaces } = useWorkspaces()
  const selectedWorkspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enterWorkspace = useWorkspaceStore((state) => state.enterWorkspace)
  const hasUnsavedChanges = useWorkspaceStore((state) => state.hasUnsavedChanges)
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === selectedWorkspaceId)
  const routeTitle = t(getRouteTitleKey(location.pathname))
  const trail = useBreadcrumbTrail()
  const search = useWorkspaceSearch()
  const topbarSearchRef = useRef<HTMLButtonElement>(null)
  function switchWorkspace(workspaceId: string) {
    // The route blocker can't undo enterWorkspace, so stop before the edit is thrown away.
    if (hasUnsavedChanges) { toast.warning(t('shell.unsavedToast')); return }
    enterWorkspace(workspaceId)
    const segments = location.pathname.split('/').filter(Boolean).slice(1)
    const isDetailRoute = (segments[0] === 'policies' && segments.length > 1) || (segments[0] === 'repositories' && segments.length > 1)
    const targetPath = withWorkspaceId(isDetailRoute ? `/${segments[0]}` : segments.length ? `/${segments.join('/')}` : '/', workspaceId)
    // Filters describe the workspace being left; carrying them over hides the new workspace's content.
    const search = isDetailRoute ? '' : withoutWorkspaceFilters(location.search)
    navigate(`${targetPath}${search}${location.hash}`, { replace: true })
  }
  return <div className="app-shell">
    <MaintenanceBanner />
    <NavigationProgress state={navigationState} />
    <OfferBanner />
    <WorkspaceAnnouncements workspaceId={selectedWorkspaceId}>{(note, loading) => <TooltipProvider>
      <SidebarProvider className="app-workspace-layout" style={{ '--sidebar-width': '15rem', '--sidebar-width-icon': '3.5rem' } as CSSProperties}>
        <AppSidebar
          workspaceId={selectedWorkspaceId}
          workspaceName={selectedWorkspace ? displayWorkspaceName(selectedWorkspace.name) : t('shell.yourWorkspace')}
          workspaces={workspaces}
          onSelectWorkspace={switchWorkspace}
          onSearch={(fromDrawer) => search.show(fromDrawer ? topbarSearchRef.current : null)}
          onSearchIntent={search.preload}
        />
        <div className="app-main-column">
        <div className="app-panel">
        <header className="topbar">
          <div className="topbar-context">
            <SidebarTrigger aria-label={t('shell.toggleSidebar')} aria-keyshortcuts="Meta+B Control+B" title={t('shell.toggleSidebarTitle')} />
            <UpdateAttentionDot />
            <Breadcrumb className="workspace-breadcrumb">
              <BreadcrumbList>
                <BreadcrumbItem><BreadcrumbLink render={<NavLink to={withWorkspaceId('/', selectedWorkspaceId)} />}>{selectedWorkspace ? displayWorkspaceName(selectedWorkspace.name) : t('shell.workspace')}</BreadcrumbLink></BreadcrumbItem>
                <BreadcrumbSeparator />
                {trail ? trail.map((step) => <Fragment key={step.label + (step.to ?? '')}>
                  <BreadcrumbItem className={step.to ? undefined : 'breadcrumb-current'}>{step.pending ? <span className="breadcrumb-pending" role="status" aria-label={t('shell.loading')}><span aria-hidden="true" /></span> : step.to ? <BreadcrumbLink render={<NavLink to={withWorkspaceId(step.to, selectedWorkspaceId)} />}>{step.label}</BreadcrumbLink> : <BreadcrumbPage title={step.label}>{step.label}</BreadcrumbPage>}</BreadcrumbItem>
                  {step !== trail[trail.length - 1] && <BreadcrumbSeparator />}
                </Fragment>) : <BreadcrumbItem><BreadcrumbPage>{routeTitle}</BreadcrumbPage></BreadcrumbItem>}
              </BreadcrumbList>
            </Breadcrumb>
          </div>
          <div className="topbar-bell"><NotificationBell layout="topbar" workspaceId={selectedWorkspaceId} /></div>
          <button ref={topbarSearchRef} type="button" className="topbar-search" aria-label={t('shell.searchAria')} onClick={() => search.show()} onPointerEnter={search.preload} onFocus={search.preload}><Search aria-hidden="true" strokeWidth={1.75} /></button>
        </header>
        <UpdateDialogs />
        {note}
        {loading}
        <ScrollArea hidden={Boolean(loading)} className="app-panel-scroll-root" viewportClassName="app-panel-scroll" viewportProps={{ style: { overflowX: 'hidden' } }}>
        <SidebarInset className="main-content"><AnimatePresence mode="wait"><motion.div key={location.pathname} className="route-page-content" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(-4px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.22, ease: [0.23, 1, 0.32, 1] }}><WorkspaceMfaGate workspaceId={selectedWorkspaceId} workspaceName={selectedWorkspace?.name} requireMfa={selectedWorkspace?.requireMfa}>{outlet}</WorkspaceMfaGate></motion.div></AnimatePresence></SidebarInset>
        </ScrollArea>
        </div>
        </div>
        {search.dialog}
        <GithubFirstEntryPrompt />
      </SidebarProvider>
    </TooltipProvider>}</WorkspaceAnnouncements>
  </div>
}

function NavigationProgress({ state }: { state: 'idle' | 'loading' | 'submitting' }) {
  const [visible, setVisible] = useState(false)
  const hideTimer = useRef<number | undefined>(undefined)
  const pending = state !== 'idle'

  useEffect(() => {
    if (pending) {
      window.clearTimeout(hideTimer.current)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVisible(true)
      return
    }
    if (visible) hideTimer.current = window.setTimeout(() => setVisible(false), 180)
    return () => window.clearTimeout(hideTimer.current)
  }, [pending, visible])

  return <div className={`navigation-progress ${visible ? 'is-visible' : ''} ${pending ? 'is-pending' : ''}`} aria-hidden="true"><span /></div>
}

export function SectionHeading({ eyebrow, title, description, action, clampTitle }: { eyebrow?: string; title: string; description?: string; action?: ReactNode; clampTitle?: boolean }) {
  return <div className="section-heading"><div>{eyebrow && <p className="section-eyebrow">{eyebrow}</p>}<h1 className={clampTitle ? 'line-clamp-2' : undefined} title={clampTitle ? title : undefined}>{title}</h1>{description && <p className="section-description">{description}</p>}</div>{action && <div className="section-action">{action}</div>}</div>
}

function getRouteTitleKey(pathname: string) {
  const routePath = `/${pathname.split('/').filter(Boolean).slice(1).join('/')}`
  if (routePath.startsWith('/policies/')) return 'shell.routes.policyDetails' as const
  if (routePath.startsWith('/repositories/')) return routePath.split('/').length > 3 ? 'shell.routes.pullRequest' as const : 'shell.routes.repository' as const
  if (routePath.startsWith('/security-reviews/')) return routePath === '/security-reviews/risk-types' ? 'shell.routes.riskTypes' as const : 'shell.routes.securityReview' as const
  if (routePath.startsWith('/training-data/')) return 'shell.routes.trainingSample' as const
  if (routePath === '/workspace-management') return 'shell.routes.workspaceSettings' as const
  if (routePath === '/api-keys') return 'shell.routes.apiKeys' as const
  if (routePath === '/notifications') return 'shell.routes.notifications' as const
  return navigationGroups.flatMap((group) => group.items).find((item) => item.to === routePath)?.labelKey ?? 'shell.routes.overview'
}

/** Query values that describe one workspace's list state (filters, paging, the create dialog). */
const workspaceViewParams = ['label', 'q', 'status', 'page', 'new', 'state']

function withoutWorkspaceFilters(search: string) {
  const params = new URLSearchParams(search)
  for (const name of workspaceViewParams) params.delete(name)
  const remaining = params.toString()
  return remaining ? `?${remaining}` : ''
}
