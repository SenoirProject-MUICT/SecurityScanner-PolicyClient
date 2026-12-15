import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate, useNavigation, useOutlet } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { AppSidebar } from '@/components/shell/sidebar'
import { navigationGroups } from '@/constants/navigation'
import { Breadcrumb, BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePolicySearch } from '@/components/policy-search'
import { Search } from 'lucide-react'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { useReviewRequest } from '@/libs/repositories/hooks'
import { UpdateNotice } from '@/components/update-notice'
import { toast } from 'sonner'

export function AppShell() {
  return <AppLayout />
}

function AppLayout() {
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
  const routeTitle = getRouteTitle(location.pathname)
  const pullRequestRoute = getPullRequestRoute(location.pathname)
  const search = usePolicySearch()
  const topbarSearchRef = useRef<HTMLButtonElement>(null)
  function switchWorkspace(workspaceId: string) {
    // The route blocker can't undo enterWorkspace, so stop before the edit is thrown away.
    if (hasUnsavedChanges) { toast.warning('Save or discard your workspace name change before leaving.'); return }
    enterWorkspace(workspaceId)
    const segments = location.pathname.split('/').filter(Boolean).slice(1)
    const isDetailRoute = (segments[0] === 'policies' && segments.length > 1) || (segments[0] === 'repositories' && segments.length > 1)
    const targetPath = withWorkspaceId(isDetailRoute ? `/${segments[0]}` : segments.length ? `/${segments.join('/')}` : '/', workspaceId)
    // Filters describe the workspace being left; carrying them over hides the new workspace's content.
    const search = isDetailRoute ? '' : withoutWorkspaceFilters(location.search)
    navigate(`${targetPath}${search}${location.hash}`, { replace: true })
  }
  return <div className="app-shell">
    <NavigationProgress state={navigationState} />
    <TooltipProvider>
      <SidebarProvider className="app-workspace-layout" style={{ '--sidebar-width': '15rem', '--sidebar-width-icon': '3.5rem' } as CSSProperties}>
        <AppSidebar
          workspaceId={selectedWorkspaceId}
          workspaceName={selectedWorkspace?.name ?? 'Your workspace'}
          workspaces={workspaces}
          onSelectWorkspace={switchWorkspace}
          onSearch={(fromDrawer) => search.show(fromDrawer ? topbarSearchRef.current : null)}
          onSearchIntent={search.preload}
        />
        <div className="app-main-column">
        <div className="app-panel">
        <header className="topbar">
          <div className="topbar-context">
            <SidebarTrigger aria-label="Toggle sidebar" aria-keyshortcuts="Meta+B Control+B" title="Toggle sidebar (⌘B or Ctrl+B)" />
            <Breadcrumb className="workspace-breadcrumb">
              <BreadcrumbList>
                <BreadcrumbItem><BreadcrumbLink render={<NavLink to={withWorkspaceId('/', selectedWorkspaceId)} />}>{selectedWorkspace?.name ?? 'Workspace'}</BreadcrumbLink></BreadcrumbItem>
                <BreadcrumbSeparator />
                {pullRequestRoute
                  ? <PullRequestCrumbs workspaceId={selectedWorkspaceId} repositoryId={pullRequestRoute.repositoryId} requestId={pullRequestRoute.requestId} />
                  : <BreadcrumbItem><BreadcrumbPage>{routeTitle}</BreadcrumbPage></BreadcrumbItem>}
              </BreadcrumbList>
            </Breadcrumb>
          </div>
          <button ref={topbarSearchRef} type="button" className="topbar-search" aria-label="Search policies" onClick={() => search.show()} onPointerEnter={search.preload} onFocus={search.preload}><Search aria-hidden="true" strokeWidth={1.75} /></button>
        </header>
        <UpdateNotice />
        <div className="app-panel-scroll">
        <SidebarInset className="main-content"><AnimatePresence mode="wait"><motion.div key={location.pathname} className="route-page-content" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(-4px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.22, ease: [0.23, 1, 0.32, 1] }}>{outlet}</motion.div></AnimatePresence></SidebarInset>
        </div>
        </div>
        </div>
        {search.dialog}
      </SidebarProvider>
    </TooltipProvider>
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

function getPullRequestRoute(pathname: string) {
  const segments = pathname.split('/').filter(Boolean).slice(1)
  return segments[0] === 'repositories' && segments.length === 3 ? { repositoryId: segments[1], requestId: segments[2] } : null
}

/** Workspace › repository name › pull request, once the pull request is known. */
function PullRequestCrumbs({ workspaceId, repositoryId, requestId }: { workspaceId: string; repositoryId: string; requestId: string }) {
  const { request, isLoading } = useReviewRequest(requestId)
  if (isLoading) return <><BreadcrumbItem><span aria-hidden="true" className="inline-block h-4 w-24 animate-pulse rounded bg-[var(--surface-hover,var(--muted))]" /></BreadcrumbItem><BreadcrumbSeparator /><BreadcrumbItem><span role="status" className="sr-only">Loading pull request</span><span aria-hidden="true" className="inline-block h-4 w-40 animate-pulse rounded bg-[var(--surface-hover,var(--muted))]" /></BreadcrumbItem></>
  if (!request) return <><BreadcrumbItem><BreadcrumbLink render={<NavLink to={withWorkspaceId(`/repositories/${repositoryId}`, workspaceId)} />}>Repository</BreadcrumbLink></BreadcrumbItem><BreadcrumbSeparator /><BreadcrumbItem><BreadcrumbPage>Pull request</BreadcrumbPage></BreadcrumbItem></>
  const name = request.repositoryFullName.split('/').pop() || request.repositoryFullName
  return <>
    <BreadcrumbItem className="max-sm:hidden"><BreadcrumbLink className="block max-w-[240px] truncate" title={request.repositoryFullName} render={<NavLink to={withWorkspaceId(`/repositories/${repositoryId}`, workspaceId)} />}>{name}</BreadcrumbLink></BreadcrumbItem>
    <BreadcrumbItem className="sm:hidden"><BreadcrumbEllipsis /></BreadcrumbItem>
    <BreadcrumbSeparator />
    <BreadcrumbItem className="min-w-0"><BreadcrumbPage className="block max-w-[150px] truncate sm:max-w-[420px]" title={request.title}>{request.title}</BreadcrumbPage></BreadcrumbItem>
  </>
}

function getRouteTitle(pathname: string) {
  const routePath = `/${pathname.split('/').filter(Boolean).slice(1).join('/')}`
  if (routePath.startsWith('/policies/')) return 'Policy details'
  if (routePath.startsWith('/repositories/')) return routePath.split('/').length > 3 ? 'Pull request' : 'Repository'
  if (routePath === '/workspace-management') return 'Workspace settings'
  if (routePath === '/settings') return 'Account settings'
  if (routePath === '/app-settings') return 'App settings'
  return navigationGroups.flatMap((group) => group.items).find((item) => item.to === routePath)?.label ?? 'Overview'
}

/** Query values that describe one workspace's list state (filters, paging, the create dialog). */
const workspaceViewParams = ['label', 'q', 'status', 'page', 'new']

function withoutWorkspaceFilters(search: string) {
  const params = new URLSearchParams(search)
  for (const name of workspaceViewParams) params.delete(name)
  const remaining = params.toString()
  return remaining ? `?${remaining}` : ''
}
