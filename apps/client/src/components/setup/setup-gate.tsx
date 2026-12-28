import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { WorkspaceLoading } from '@/components/workspace-loading'
import { queryClient } from '@/libs/api/query-client'
import { setupQueryKeys, useSetupState } from '@/libs/setup/hooks'

const SetupWizard = lazy(() => import('@/pages/setup/setup-wizard').then((module) => ({ default: module.SetupWizard })))
const SetupUnreachable = lazy(() => import('@/pages/setup/setup-unreachable').then((module) => ({ default: module.SetupUnreachable })))

/**
 * While first-run setup is open, every address shows the wizard and nothing else (the sign-in page
 * never mounts). If the server can't be asked, the app stays closed. Once setup is done it renders the app.
 */
export function SetupGate({ children }: { children: ReactNode }) {
  const setup = useSetupState()
  if (setup.isError || (setup.isPending && setup.errorUpdatedAt > 0)) {
    return <Suspense fallback={<WorkspaceLoading />}><SetupUnreachable retrying={setup.isFetching} onRetry={() => void setup.refetch()} /></Suspense>
  }
  if (setup.isPending) return <CheckingSetup />
  if (setup.data === 'required') {
    return <Suspense fallback={<WorkspaceLoading />}><SetupWizard onGone={() => queryClient.setQueryData(setupQueryKeys.state(), 'done')} /></Suspense>
  }
  return children
}

/** The app's Z loader, but only if the check takes longer than the loader's own 150ms reveal, so a quick check never draws a Z that then restarts. */
function CheckingSetup() {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setRevealed(true), 150)
    return () => window.clearTimeout(timer)
  }, [])
  return <WorkspaceLoading hidden={!revealed} />
}
