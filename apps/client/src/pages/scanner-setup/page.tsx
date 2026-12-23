import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeading } from '@/components/page-heading'
import { SetupForm } from '@/components/scanner-setup/setup-form'
import { SetupResult } from '@/components/scanner-setup/setup-result'
import { StateView } from '@/components/state-view/state-view'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { useRepositoryConnections } from '@/libs/repositories/hooks'
import { useScannerVersions, useSetupPullRequest, useSetupSuggestions } from '@/libs/scanner-setup/hooks'
import type { SetupPullRequest } from '@/libs/scanner-setup'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

const BRANCH = 'policydesk/skillscan-setup'

export function ScannerSetupPage() {
  const { repositoryId } = useParams()
  const navigate = useNavigate()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { connections, isLoading, error, refetch } = useRepositoryConnections()
  const repository = connections.flatMap((connection) => connection.repositories).find((item) => item.id === repositoryId && item.isLinked)
  const target = { id: repositoryId ?? '', name: repository?.name ?? '' }
  const current = useSetupPullRequest(target, Boolean(repository))
  const suggestions = useSetupSuggestions(target)
  const versions = useScannerVersions()
  const [opened, setOpened] = useState<SetupPullRequest | null>(null)
  const backTo = withWorkspaceId(`/repositories/${repositoryId}`, workspaceId)

  usePageBreadcrumb(repository ? [{ label: repository.name, to: `/repositories/${repositoryId}` }, { label: 'Set up scanner' }] : [{ label: 'Repository', pending: isLoading }])

  if (isLoading) return <Skeletons />
  if (!repository) return <div className="w-full">
    <PageHeading title={error ? 'Couldn’t load repository' : 'Repository not available'} />
    {error && <Alert variant="destructive" className="mb-4"><AlertCircle /><AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">{error}<Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => void refetch()}>Try again</Button></AlertDescription></Alert>}
    <Button variant="outline" className="max-sm:h-11" nativeButton={false} render={<Link role="link" to={withWorkspaceId('/repositories', workspaceId)} />}>Back to Repository</Button>
  </div>

  const heading = <PageHeading title={`Set up the scanner for ${repository.name}`} description="Policy Desk opens a pull request with two files. You check it and merge it; nothing changes before that." />
  const existing = opened ?? current.pullRequest

  let body
  if (opened) body = <SetupResult pullRequest={opened} repositoryUrl={repository.url} backTo={backTo} alreadyOpen={opened.reused} />
  else if (current.isLoading || suggestions.isLoading || versions.isLoading) body = <Skeletons bare />
  else if (existing) body = <SetupResult pullRequest={existing} repositoryUrl={repository.url} backTo={backTo} alreadyOpen />
  else if (suggestions.error || !suggestions.suggestions || versions.error) body = <StateView kind="error" size="section" title="We couldn’t read this repository" description={suggestions.error || versions.error || 'GitHub didn’t answer. Try again in a moment.'} action={{ label: 'Try again', onClick: () => { void suggestions.refetch(); void versions.refetch() } }} secondaryAction={{ label: 'Back to repository', onClick: () => void navigate(backTo) }} />
  else if (!suggestions.suggestions.action_available) body = <StateView kind="no-access" size="section" title={`Set up for me isn’t available to ${repository.owner} yet`} description={suggestions.suggestions.unavailable_reason ?? 'The scanner can’t be set up for this organization yet.'} action={{ label: 'Back to repository', onClick: () => void navigate(backTo) }} />
  else body = <SetupForm repository={target} branch={BRANCH} suggestions={suggestions.suggestions} versions={versions.versions} onOpened={setOpened} />

  return <div className="w-full">{heading}{body}</div>
}

function Skeletons({ bare = false }: { bare?: boolean }) {
  const content = <LoadingStatus label="Loading scanner setup">
    <div className="grid gap-10 md:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3"><Skeleton className="h-6 w-56" />{[0, 1, 2, 3].map((item) => <Skeleton key={item} className="h-9 w-full" />)}</div>
      <Skeleton className="h-64 w-full" />
    </div>
  </LoadingStatus>
  if (bare) return content
  return <div className="w-full"><PageHeading title={<Skeleton aria-hidden="true" className="h-7 w-72" />} description={<Skeleton aria-hidden="true" className="h-4 w-90 max-w-full" />} />{content}</div>
}
