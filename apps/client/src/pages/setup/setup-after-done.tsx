import { useState } from 'react'
import { Navigate, useLocation, useSearchParams } from 'react-router'
import { NoPermissionPage } from '@/components/no-permission-page'
import { WorkspaceLoading } from '@/components/workspace-loading'
import { usePlatformRole } from '@/libs/platform/hooks'
import { clearFinishFlag, readFinishFlag } from '@/libs/setup/finish-flag'
import { usePlatformMe } from '@/libs/setup/hooks'
import { useAuth } from '@/stores/auth-store'
import type { GithubResult } from './github-step'
import { SetupWizard } from './setup-wizard'

const RESULTS: readonly GithubResult[] = ['connected', 'already_connected', 'cancelled', 'github_error', 'expired']

/**
 * /setup and /setup/* after setup is done. Nobody may open them, except the new owner still on steps 3
 * and 4 in the tab that claimed. Everyone else sees the plain no-permission screen.
 */
export function SetupAfterDone() {
  const { user, isLoading } = useAuth()
  const [params] = useSearchParams()
  const { pathname } = useLocation()
  const [dismissed, setDismissed] = useState(false)
  const flag = readFinishFlag()
  const returning = pathname.startsWith('/setup/github')
  const result = params.get('result')
  const eligible = Boolean(flag && user && flag.userId === user.id) && !dismissed && !(returning && result === 'not_owner')
  const adminReturn = Boolean(returning && user && !eligible && !dismissed && RESULTS.some((item) => item === result))
  const me = usePlatformMe(eligible)
  const platform = usePlatformRole(adminReturn)

  if (isLoading || (eligible && me.isPending) || (adminReturn && !platform.isFetched)) return <WorkspaceLoading />
  if (eligible && flag && me.data?.isPlatformOwner) {
    return <SetupWizard finishing initialStep={flag.step} githubResult={RESULTS.find((item) => item === result) ?? null} onGone={() => { clearFinishFlag(); setDismissed(true) }} />
  }
  if (adminReturn && platform.isPlatformOwner) {
    return <Navigate replace to={`/?settings=admin-github&github-result=${encodeURIComponent(result ?? '')}`} />
  }
  return <NoPermissionPage />
}
