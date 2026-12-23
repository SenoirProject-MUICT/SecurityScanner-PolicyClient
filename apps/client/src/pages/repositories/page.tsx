import { useCallback, useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import { GithubAccountPicker } from '@/components/github/account-picker'
import { GithubConnectError, GithubFinishConnect } from '@/components/github-connect-result'
import { RepositoryConnections } from '@/components/repository-connections'
import { parseGithubCallback, withoutGithubCallback, type GithubCallbackReason } from '@/libs/repositories/callback'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'

export function RepositoriesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const outcome = parseGithubCallback(searchParams)
  const { canConnectGitHub } = useWorkspacePermissions()
  const [focusOn, setFocusOn] = useState<'connect' | 'heading'>()
  const clearOutcome = useCallback(() => setSearchParams(withoutGithubCallback, { replace: true }), [setSearchParams])
  const cancel = useCallback(() => { clearOutcome(); setFocusOn('connect') }, [clearOutcome])
  const linked = useCallback(() => { clearOutcome(); setFocusOn('heading') }, [clearOutcome])
  /** Put the failure in the address, so it takes the empty state's place like one GitHub sent back. */
  const failed = useCallback((reason: GithubCallbackReason | null) => setSearchParams((current) => {
    const next = withoutGithubCallback(current)
    if (reason) { next.set('github', 'error'); next.set('reason', reason) }
    return next
  }, { replace: true }), [setSearchParams])

  // The connected page's own notice says the imports are under way.
  useEffect(() => {
    if (searchParams.get('github') === 'connected') clearOutcome()
  }, [searchParams, clearOutcome])

  // Older GitHub manifest callbacks returned here without a destination.
  if (searchParams.get('github_app') === 'error') {
    const next = new URLSearchParams(searchParams)
    next.delete('settings')
    next.set('section', 'integrations')
    return <Navigate replace to={`../workspace-management?${next}`} />
  }

  const linking = canConnectGitHub && (outcome?.kind === 'choose' || outcome?.kind === 'confirm')
  return <RepositoryConnections focusOn={focusOn} failure={outcome?.kind === 'error' ? outcome.reason : undefined} onDismissFailure={cancel}
    linkingStep={!linking ? null : outcome.kind === 'choose'
      ? <GithubAccountPicker token={outcome.token} onLinked={linked} onCancel={cancel} onFailed={failed} />
      : <GithubFinishConnect token={outcome.token} installationId={outcome.installationId} onLinked={linked} onFailed={failed} />}>
    {outcome?.kind === 'error' && <GithubConnectError outcome={outcome} onDismiss={cancel} />}
  </RepositoryConnections>
}
