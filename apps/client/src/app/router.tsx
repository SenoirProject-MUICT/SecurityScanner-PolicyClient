import { useCallback, useEffect, useRef, useState } from 'react'
import { createBrowserRouter, isRouteErrorResponse, Navigate, Outlet, replace, useLocation, useMatches, useNavigate, useParams, useRouteError, useSearchParams, type LoaderFunctionArgs } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Button } from '@/components/ui/button'
import { authService } from '@/libs/auth'
import { initializeAuthStore, useAuth, useAuthStore } from '@/stores/auth-store'
import { AppShell } from '@/components/app-shell'
import { WorkspaceLoading } from '@/components/workspace-loading'
import { useWorkspaceRole, useWorkspaces } from '@/libs/workspaces/hooks'
import { canAccessTrainingData, canDraftWithAI, canReviewScans, canSetUpScanner, canViewWorkspaceSettings } from '@/libs/workspaces/permissions'
import type { WorkspaceRole } from '@/libs/workspaces/types'
import { WorkspaceAccessDeniedPage, WorkspaceSetupPage } from '@/pages/workspace-setup/page'
import { WorkspacesPage } from '@/pages/workspaces/page'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { toast } from 'sonner'
import { SettingsOverlay } from '@/components/settings-overlay/settings-overlay'
import { WhatsNewHost } from '@/components/whats-new/whats-new-host'
import { usePreferencesStore } from '@/stores/preferences-store'
import { useWhatsNew } from '@/libs/releases/hooks'
import { useFeature, useFeatures } from '@/libs/features/hooks'
import { usePlatformRole } from '@/libs/platform/hooks'
import { pruneRecentSearches } from '@/libs/search/recent'
import { SetupGate } from '@/components/setup/setup-gate'
import { LanguageSync } from '@/components/language-sync'
import { MaintenancePage } from '@/components/maintenance/maintenance-page'
import { useMaintenanceStore } from '@/stores/maintenance-store'
import { DeletedWorkspaceResultPage } from '@/pages/deleted-workspace-result/page'
import { useDeletedWorkspaceResultStore } from '@/stores/deleted-workspace-result-store'
import { markdownRoutes } from '@/pages/help/markdown-routes'
import { helpHome } from '@/pages/help/help-menu'
import { HelpLoading, HelpPageError } from '@/pages/help/help-states'
import { helpTopics } from 'virtual:help-pages'

const router = createBrowserRouter([
// The public help site: before :workspaceId and outside AuthRoot, so no setup gate, sign-in guard or workspace request.
{ path: '/help', errorElement: <RouteErrorPage />, HydrateFallback: () => <HelpLoading loading />, lazy: async () => ({ Component: (await import('@/pages/help/help-shell')).HelpShell }), children: [
  // A page that fails stays inside the shell, so the menu is still there.
  { errorElement: <HelpPageError />, children: [
    { index: true, loader: () => {
      const home = helpHome(helpTopics)
      return home ? replace(home) : null
    }, lazy: async () => ({ Component: (await import('@/pages/help/contents-page')).HelpContentsPage }) },
    // Pages written in docs/help. The guide at /help/api is one of them.
    ...markdownRoutes,
    { path: '*', lazy: async () => ({ Component: (await import('@/pages/help/not-found-page')).HelpNotFoundPage }) },
  ] },
] },
{ element: <AuthRoot />, errorElement: <RouteErrorPage />, HydrateFallback: WorkspaceLoading, children: [
  { path: '/login', lazy: async () => ({ Component: (await import('@/pages/login/page')).LoginPage }) },
  { path: '/register', lazy: async () => ({ Component: (await import('@/pages/login/page')).LoginPage }) },
  { path: '/forgot-password', lazy: async () => ({ Component: (await import('@/pages/forgot-password/page')).ForgotPasswordPage }) },
  { path: '/reset-password', lazy: async () => ({ Component: (await import('@/pages/reset-password/page')).ResetPasswordPage }) },
  { path: '/confirm-email', lazy: async () => ({ Component: (await import('@/pages/confirm-email/page')).ConfirmEmailPage }) },
  { path: '/mfa-help', lazy: async () => ({ Component: (await import('@/pages/two-step-help/page')).TwoStepHelpPage }) },
  { path: '/mfa-recovery/cancel', lazy: async () => ({ Component: (await import('@/pages/two-step-help/page')).RecoveryVetoCancelPage }) },
  { path: '/invite', lazy: async () => ({ Component: (await import('@/pages/invite/page')).InvitePage }) },
  { path: '/maintenance', element: <MaintenancePage standalone /> },
  { path: '/account-deleted', lazy: async () => ({ Component: (await import('@/pages/account-deleted/page')).AccountDeletedPage }) },
  { element: <ProtectedLayout />, children: [
    { index: true, element: null },
    { path: ':workspaceId', element: <AppShell />, children: [
      { index: true, lazy: async () => ({ Component: (await import('@/pages/overview/page')).OverviewPage }) },
      { path: 'scan-trends', lazy: async () => ({ Component: (await import('@/pages/scan-trends/page')).ScanTrendsPage }) },
      { path: 'policies', lazy: async () => ({ Component: (await import('@/pages/policies/page')).PoliciesPage }) },
      { path: 'policies/:policyId', lazy: async () => ({ Component: (await import('@/pages/policy-detail/page')).PolicyDetailPage }) },
      { path: 'labels', lazy: async () => ({ Component: (await import('@/pages/labels/page')).LabelsPage }) },
      { path: 'api-keys', lazy: async () => ({ Component: (await import('@/pages/api-keys/page')).ApiKeysPage }) },
      // No route guard: someone who may not read it gets a page saying who can.
      { path: 'audit-log', lazy: async () => ({ Component: (await import('@/pages/audit-log/page')).AuditLogPage }) },
      { path: 'repositories', lazy: async () => ({ Component: (await import('@/pages/repositories/page')).RepositoriesPage }) },
      { path: 'repositories/:repositoryId', lazy: async () => ({ Component: (await import('@/pages/repository/page')).RepositoryPage }) },
      { element: <ScannerSetupRouteLayout />, children: [
        { path: 'repositories/:repositoryId/scanner-setup', lazy: async () => ({ Component: (await import('@/pages/scanner-setup/page')).ScannerSetupPage }) },
      ] },
      { path: 'repositories/:repositoryId/scans/:scanId', lazy: async () => ({ Component: (await import('@/pages/kept-scan/page')).KeptScanPage }) },
      { path: 'repositories/:repositoryId/:requestId', lazy: async () => ({ Component: (await import('@/pages/review-detail/page')).ReviewDetailPage }) },
      { element: <RoleRouteLayout allow={canAccessTrainingData} notice="Only a security admin or the workspace owner can open Training data" toastId="training-route-guard" />, children: [
        { path: 'training-data', lazy: async () => ({ Component: (await import('@/pages/training-data/page')).TrainingDataPage }) },
        { path: 'training-data/:sampleId', lazy: async () => ({ Component: (await import('@/pages/training-data/detail')).TrainingDetailPage }) },
      ] },
      // Members and Workspace settings belong to the owner; the assistant writes policies, so it stays with the writers.
      // Team moved into Workspace settings; old links and bookmarks land on its Members section.
      { path: 'team', element: <Navigate to="../workspace-management?section=members" replace /> },
      { element: <OwnerRouteLayout />, children: [
        { path: 'workspace-management', lazy: async () => ({ Component: (await import('@/pages/workspace-management/page')).WorkspaceManagementPage }) },
      ] },
      { element: <ScanReviewerRouteLayout />, children: [
        { path: 'security-reviews', lazy: async () => ({ Component: (await import('@/pages/security-reviews/page')).SecurityReviewsPage }) },
        { path: 'security-reviews/risk-types', lazy: async () => ({ Component: (await import('@/pages/security-reviews/risk-types-page')).RiskTypesPage }) },
        { path: 'security-reviews/:reviewId', lazy: async () => ({ Component: (await import('@/pages/security-reviews/review-page')).SecurityReviewPage }) },
      ] },
      { element: <WriterRouteLayout />, children: [
        { path: 'assistant', lazy: async () => ({ Component: (await import('@/pages/assistant/page')).AssistantPage }) },
      ] },
      { path: 'notifications', lazy: async () => ({ Component: (await import('@/pages/notifications/page')).NotificationsPage }) },
      // The personal Account page moved into the Settings overlay; old links and bookmarks land on it.
      { path: 'settings', element: <RedirectToSettings section="account" /> },
      { path: 'app-settings', loader: redirectAppSettings },
    ] },
  ] },
  { path: '/app-settings', loader: redirectAppSettings },
  { path: '/setup/*', lazy: async () => ({ Component: (await import('@/pages/setup/setup-after-done')).SetupAfterDone }) },
  ...(import.meta.env.VITE_DATA_MODE === 'mock' ? [{
    path: '/__state-view',
    lazy: async () => ({ Component: (await import('@/visual/stories/state-view')).StateViewStoryPage }),
  }] : []),
  { path: '*', element: <Navigate to="/" replace /> },
] }])

/** /:workspace/settings → /:workspace?settings=account, keeping the history entry flagged as an in-app open off. */
function RedirectToSettings({ section }: { section: string }) {
  const { workspaceId = '' } = useParams()
  return <Navigate replace to={`${withWorkspaceId('/', workspaceId)}?settings=${section}`} />
}

/** Old bookmarks and stored notification links open Settings or Workspace Integrations, never a standalone page. */
function redirectAppSettings({ params: { workspaceId = '' }, request }: LoaderFunctionArgs) {
  const { searchParams, hash } = new URL(request.url)
  const about = searchParams.get('section') === 'about' && !searchParams.has('github_app')
  searchParams.delete('section')
  if (searchParams.has('github_app') && workspaceId) {
    searchParams.set('section', 'integrations')
    return replace(`${withWorkspaceId('/workspace-management', workspaceId)}?${searchParams}${hash}`)
  }
  searchParams.set('settings', about || searchParams.has('github_app') ? 'about' : 'admin-github')
  return replace(`${withWorkspaceId('/', workspaceId)}?${searchParams}${hash}`)
}

export function AppRouter() { return <RouterProvider router={router} /> }

function RouteErrorPage({ sessionUnavailable = false }: { sessionUnavailable?: boolean }) {
  const error = useRouteError()
  const navigate = useNavigate()
  const status = isRouteErrorResponse(error) ? `ERROR ${error.status}` : 'TEMPORARY ISSUE'

  return <main className="route-error-page">
    <section className="route-error-content" aria-labelledby="route-error-title">
      <p className="route-error-eyebrow">ZENTRA <span aria-hidden="true">/</span> {status}</p>
      <h1 id="route-error-title">This page couldn’t load.</h1>
      <p className="route-error-description">{sessionUnavailable
        ? 'Zentra couldn’t check your session. Try again or sign out on this device.'
        : 'Something interrupted the page while it was opening. Try again, or return to your workspace and continue from there.'}</p>
      <div className="route-error-actions">
        <Button className="primary-action" onClick={() => window.location.reload()}>Try again</Button>
        {sessionUnavailable
          ? <Button variant="outline" onClick={() => {
            // The auth service clears this device even if the server is unreachable.
            void authService.signOut().catch(() => {}).finally(() => navigate('/login', { replace: true }))
          }}>Sign out</Button>
          : <Button variant="outline" onClick={() => navigate('/')}>Return to workspaces</Button>}
      </div>
    </section>
  </main>
}

function AuthRoot() {
  const unavailable = useAuthStore(state => state.unavailable)
  useEffect(() => { void initializeAuthStore() }, [])
  return <><LanguageSync /><SetupGate>{unavailable ? <RouteErrorPage sessionUnavailable /> : <Outlet />}</SetupGate></>
}

/**
 * Owner-only destinations (Members, Workspace settings). Someone who may not see the page — even
 * by typing the URL — is replaced straight to the workspace Overview before the page can render,
 * with one notice explaining why.
 */
function OwnerRouteLayout() {
  const [params] = useSearchParams()
  const training = params.get('section') === 'training-data'
  return <RoleRouteLayout allow={training ? canAccessTrainingData : canViewWorkspaceSettings}
    notice={training ? 'Only a security admin or the workspace owner can view training retention' : 'Only the workspace owner can open this page'}
    toastId="owner-route-guard" />
}

/** Security reviews: security admins and the owner, the same people the server lets in. */
function ScanReviewerRouteLayout() {
  return <RoleRouteLayout allow={canReviewScans} notice="Only a security admin or the workspace owner can open security reviews" toastId="scan-review-route-guard" />
}

/** Writer-only destinations: the assistant saves policies, so a reviewer is turned away the same way. */
function WriterRouteLayout() {
  const draftEnabled = useFeature('draftWithAi')
  return <RoleRouteLayout allow={(role) => draftEnabled && canDraftWithAI(role)} notice={draftEnabled ? 'Only a security admin or the workspace owner can open this page' : 'Draft with AI is currently unavailable'} toastId="writer-route-guard" />
}

/** Setting up the scanner opens a pull request, so only security admins and the owner may open the page. */
function ScannerSetupRouteLayout() {
  return <RoleRouteLayout allow={canSetUpScanner} notice="Only a security admin or the workspace owner can set up the scanner" toastId="scanner-setup-route-guard" />
}

function RoleRouteLayout({ allow, notice, toastId }: { allow: (role: WorkspaceRole | null | undefined) => boolean; notice: string; toastId: string }) {
  const { workspaceId = '' } = useParams()
  const navigate = useNavigate()
  const { role, isLoading } = useWorkspaceRole()
  const [params] = useSearchParams()
  const returned = params.get('github_app') === 'error' ? params.get('reason') : null

  useEffect(() => {
    if (isLoading || allow(role)) return
    toast.info(notice, { id: toastId })
    // A GitHub return error must still be seen by someone who lost access while on GitHub: show it in About.
    const query = returned ? `?${new URLSearchParams({ settings: 'about', github_app: 'error', reason: returned })}` : ''
    navigate(`${withWorkspaceId('/', workspaceId)}${query}`, { replace: true })
  }, [isLoading, role, workspaceId, allow, notice, toastId, navigate, returned])

  if (isLoading || !allow(role)) return null
  return <Outlet />
}
function ProtectedLayout() {
  const { user, isLoading } = useAuth()
  const { workspaces, selectedWorkspaceId, enterWorkspace, isLoading: isWorkspaceLoading, error: workspaceError, accessDenied, refetch, createWorkspace, joinWorkspace, leaveWorkspace: leaveMembership, isMutating } = useWorkspaces()
  const enteredWorkspaceId = useWorkspaceStore((state) => state.enteredWorkspaceId)
  const leaveWorkspace = useWorkspaceStore((state) => state.leaveWorkspace)
  const accessNotice = useWorkspaceStore((state) => state.accessNotice)
  const setAccessNotice = useWorkspaceStore((state) => state.setAccessNotice)
  const location = useLocation()
  const navigate = useNavigate()
  const justDeletedWorkspace = useDeletedWorkspaceResultStore((state) => state.justDeleted)
  const clearJustDeleted = useDeletedWorkspaceResultStore((state) => state.clear)
  const routeWorkspaceId = useMatches().map((match) => match.params.workspaceId).find(Boolean) ?? ''
  const reduceMotion = useReducedMotion()
  const routeWorkspaceExists = workspaces.some((workspace) => workspace.id === routeWorkspaceId)
  const workspaceLoadError = workspaces.length ? '' : workspaceError
  const previousPathRef = useRef(location.pathname)
  const workspaceState = routeWorkspaceId && routeWorkspaceExists
    ? enteredWorkspaceId === routeWorkspaceId && selectedWorkspaceId === routeWorkspaceId ? 'workspace-ready' : 'workspace-restoring'
    : !workspaces.length ? 'workspace-setup' : 'workspace-picker'
  // The loader owns the first moment: keep it until the Z finishes, but never hold the app more
  // than 800ms past the moment its data is ready (design-loading-screen.md, "Exit").
  // Losing access leaves the workspace but keeps the cached list, which reads as "restoring";
  // the access-disabled screen must not wait behind the loader for a restore that cannot happen.
  const loading = isLoading || isWorkspaceLoading || (!accessDenied && workspaceState === 'workspace-restoring')
  const [showLoader, setShowLoader] = useState(loading)
  const [loaderRevealed, setLoaderRevealed] = useState(false)
  const [loaderSettled, setLoaderSettled] = useState(false)
  const loaderStartedAtRef = useRef<number | null>(null)
  const handleLoaderSettled = useCallback(() => setLoaderSettled(true), [])
  const loaderVisible = loading || showLoader
  // Data ready before the 150ms reveal: keep the mark hidden through the exit cross-fade so a
  // fast load never flashes a half-faded Z.
  const loaderHidden = !loading && !loaderRevealed

  useEffect(() => {
    if (!loading) return
    loaderStartedAtRef.current = performance.now()
    const show = window.setTimeout(() => setShowLoader(true), 0)
    const reveal = window.setTimeout(() => setLoaderRevealed(true), 150)
    return () => {
      window.clearTimeout(show)
      window.clearTimeout(reveal)
    }
  }, [loading])

  useEffect(() => {
    if (loading || !showLoader) return
    const finish = () => {
      setShowLoader(false)
      setLoaderRevealed(false)
      setLoaderSettled(false)
    }
    // Under 150ms nothing has appeared yet; under reduced motion the mark is already complete.
    if (!loaderRevealed || loaderSettled) {
      const exit = window.setTimeout(finish, 0)
      return () => window.clearTimeout(exit)
    }
    const elapsed = loaderStartedAtRef.current === null ? Number.POSITIVE_INFINITY : performance.now() - loaderStartedAtRef.current
    const hold = Math.min(800, Math.max(0, 1090 - elapsed))
    const timer = window.setTimeout(finish, hold)
    return () => window.clearTimeout(timer)
  }, [loading, showLoader, loaderRevealed, loaderSettled])

  useEffect(() => {
    if (previousPathRef.current === location.pathname) return
    previousPathRef.current = location.pathname
    if (routeWorkspaceId) void refetch()
  }, [location.pathname, routeWorkspaceId, refetch])

  useEffect(() => {
    if (isWorkspaceLoading) return
    if (accessDenied) {
      if (enteredWorkspaceId) leaveWorkspace()
      return
    }
    if (routeWorkspaceExists && routeWorkspaceId) {
      if (enteredWorkspaceId !== routeWorkspaceId || selectedWorkspaceId !== routeWorkspaceId) enterWorkspace(routeWorkspaceId)
    } else if (routeWorkspaceId && !workspaceLoadError && enteredWorkspaceId === routeWorkspaceId) {
      if (!accessNotice) setAccessNotice('Your access to that workspace has ended, or the workspace is no longer available.')
      leaveWorkspace()
      navigate('/', { replace: true })
    } else if (enteredWorkspaceId) {
      leaveWorkspace()
    }
  }, [isWorkspaceLoading, accessDenied, workspaceLoadError, routeWorkspaceExists, routeWorkspaceId, enteredWorkspaceId, selectedWorkspaceId, accessNotice, setAccessNotice, enterWorkspace, leaveWorkspace, navigate])

  // Creating or joining a workspace goes straight into it.
  const openWorkspace = (workspaceId: string) => navigate(withWorkspaceId('/', workspaceId), { replace: true })
  const createAndOpen = (name: string) => createWorkspace(name, openWorkspace)
  const joinAndOpen = (code: string) => joinWorkspace(code, openWorkspace)

  // The just-deleted result belongs to the account that deleted the workspace; sign-out or an
  // account switch clears it so nobody else ever sees that workspace name or deadline.
  useEffect(() => {
    if (justDeletedWorkspace && justDeletedWorkspace.userId !== user?.id) clearJustDeleted()
  }, [justDeletedWorkspace, user?.id, clearJustDeleted])

  const userId = user?.id
  const maintenanceActive = useMaintenanceStore((state) => state.active)
  useEffect(() => { if (userId) void usePreferencesStore.getState().load(userId) }, [userId])
  useWhatsNew() // starts the read-state request early, so the gear dot is ready when the shell is
  const featuresQuery = useFeatures() // prefetches feature flags for sidebar and notifications
  const platformRole = usePlatformRole(Boolean(userId))

  useEffect(() => {
    if (!userId || isWorkspaceLoading || workspaceError) return
    const allowedWorkspaceIds = workspaces.map((workspace) => workspace.id)
    const rolesByWorkspace: Record<string, WorkspaceRole> = {}
    for (const workspace of workspaces) rolesByWorkspace[workspace.id] = workspace.role
    pruneRecentSearches(window.localStorage, userId, {
      allowedWorkspaceIds,
      rolesByWorkspace,
      ...(platformRole.isFetched && !platformRole.isError ? { isPlatformOwner: platformRole.isPlatformOwner } : {}),
      ...(featuresQuery.isSuccess ? { draftWithAiEnabled: Boolean(featuresQuery.data?.draftWithAi) } : {}),
    })
  }, [
    userId,
    isWorkspaceLoading,
    workspaceError,
    workspaces,
    platformRole.isFetched,
    platformRole.isError,
    platformRole.isPlatformOwner,
    featuresQuery.isSuccess,
    featuresQuery.data,
  ])

  if (maintenanceActive) return <MaintenancePage />
  if (!user && !isLoading) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
  return <>
  <AnimatePresence mode="wait" initial={false}>
    {/* The panel frame (sidebar.css) is position: fixed, and any transform on an ancestor makes
        that overlay scroll with the page. Drop the resting transform once the scale-in has
        finished, so the frame keeps covering the strip above the sticky top bar. */}
    <motion.div key={loaderVisible ? 'workspace-loading' : accessDenied ? 'workspace-access-denied' : workspaceLoadError ? 'workspace-error' : workspaceState} className="workspace-transition" transformTemplate={({ scale }, generated) => (scale === 1 ? 'none' : generated)} initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.985 }} transition={{ duration: reduceMotion ? 0.12 : 0.24, ease: [0.23, 1, 0.32, 1] }}>
      {loaderVisible ? <WorkspaceLoading onSettled={handleLoaderSettled} hidden={loaderHidden} /> : justDeletedWorkspace && justDeletedWorkspace.userId === user?.id ? <DeletedWorkspaceResultPage /> : accessDenied ? <WorkspaceAccessDeniedPage onRetry={refetch} /> : workspaceLoadError || !workspaces.length ? <WorkspaceSetupPage loadError={workspaceLoadError} accessNotice={accessNotice} createWorkspace={createAndOpen} joinWorkspace={joinAndOpen} onRetry={refetch} isMutating={isMutating} /> : workspaceState === 'workspace-picker' ? <WorkspacesPage workspaces={workspaces} accessNotice={accessNotice} enterWorkspace={(workspaceId) => { enterWorkspace(workspaceId); navigate(withWorkspaceId('/', workspaceId), { replace: true }) }} createWorkspace={createAndOpen} joinWorkspace={joinAndOpen} leaveWorkspace={leaveMembership} isMutating={isMutating} /> : <Outlet />}
    </motion.div>
  </AnimatePresence>
  {user && <><SettingsOverlay /><WhatsNewHost /></>}
  </>
}
