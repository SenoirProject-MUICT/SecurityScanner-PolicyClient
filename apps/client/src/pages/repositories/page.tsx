import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { SectionHeading } from '@/components/app-shell'
import { GithubAccountChoice, GithubConnectError, GithubFinishConnect } from '@/components/github-connect-result'
import { RepositoryConnections } from '@/components/repository-connections'
import { parseGithubCallback, withoutGithubCallback } from '@/libs/repositories/callback'
import { useIsWorkspaceAdmin } from '@/libs/workspaces/hooks'

export function RepositoriesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const outcome = parseGithubCallback(searchParams)
  const { isAdmin } = useIsWorkspaceAdmin()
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

  return <>
    <SectionHeading eyebrow="GITHUB" title="Code review" description="Review pull requests from your GitHub repositories next to your team’s policies. Open a repository to see what changed. Connecting GitHub is optional." />
    {outcome?.kind === 'error' && <GithubConnectError outcome={outcome} onDismiss={clearOutcome} />}
    {outcome?.kind === 'confirm' && isAdmin && <GithubFinishConnect token={outcome.token} installationId={outcome.installationId} onDone={clearOutcome} />}
    {outcome?.kind === 'choose' && isAdmin && <GithubAccountChoice token={outcome.token} onDone={clearOutcome} />}
    <RepositoryConnections isChoosingAccount={outcome?.kind === 'choose' || outcome?.kind === 'confirm'} focusConnect={focusConnect} />
  </>
}
