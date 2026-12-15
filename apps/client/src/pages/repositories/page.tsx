import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { GithubAccountChoice, GithubConnectError, GithubFinishConnect } from '@/components/github-connect-result'
import { RepositoryConnections } from '@/components/repository-connections'
import { parseGithubCallback, withoutGithubCallback } from '@/libs/repositories/callback'
import { useWorkspacePermissions } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

export function RepositoriesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const outcome = parseGithubCallback(searchParams)
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { canConnectGitHub } = useWorkspacePermissions()
  const [focusConnect, setFocusConnect] = useState(false)
  const clearOutcome = () => {
    setSearchParams(withoutGithubCallback, { replace: true })
    setFocusConnect(true)
  }

  useEffect(() => {
    if (searchParams.get('github') !== 'connected') return
    toast.success('GitHub connected', { id: 'github-callback', description: 'Your repositories are importing now.' })
    setSearchParams(withoutGithubCallback, { replace: true })
  }, [searchParams, setSearchParams])

  // GitHub's App creation reports back here; App settings is where it is explained and retried.
  if (searchParams.get('github_app') === 'error') return <Navigate replace to={`${withWorkspaceId('/app-settings', workspaceId)}?${searchParams.toString()}`} />

  return <RepositoryConnections isChoosingAccount={outcome?.kind === 'choose' || outcome?.kind === 'confirm'} focusConnect={focusConnect}>
    {outcome?.kind === 'error' && <GithubConnectError outcome={outcome} onDismiss={clearOutcome} />}
    {outcome?.kind === 'confirm' && canConnectGitHub && <GithubFinishConnect token={outcome.token} installationId={outcome.installationId} onDone={clearOutcome} />}
    {outcome?.kind === 'choose' && canConnectGitHub && <GithubAccountChoice token={outcome.token} onDone={clearOutcome} />}
  </RepositoryConnections>
}
