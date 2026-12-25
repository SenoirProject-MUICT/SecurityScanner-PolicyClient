import { Link, useNavigate, useParams } from 'react-router'
import { PageHeading } from '@/components/page-heading'
import { DeletedHistory } from '@/components/scan-history/deleted-history'
import { ScanHeading } from '@/components/scan-history/scan-history-entry'
import { ReviewEvidence } from '@/components/scan-reviews/review-evidence'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { goneBecause, scanTitle } from '@/libs/disconnected-history/format'
import { useKeptScan } from '@/libs/disconnected-history/hooks'
import { useHistoryDeletion } from '@/libs/history-deletion/hooks'
import { usePageBreadcrumb } from '@/libs/hooks/page-breadcrumb'
import { shortSha } from '@/libs/repositories/format'
import { useRepositoryConnections } from '@/libs/repositories/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

/** One scan, read-only, from what was saved with it. No file is asked for. */
export function KeptScanPage() {
  const { repositoryId = '', scanId = '' } = useParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const navigate = useNavigate()
  const connections = useRepositoryConnections()
  const { scan, isLoading, notFound, error, findings, findingsLoading, findingsError, refetch } = useKeptScan(scanId)
  // A connected repository lists this scan on its History tab; a disconnected one is that list.
  const repositoryPath = `/repositories/${repositoryId}${scan && !scan.repository.disconnected_at ? '?tab=history' : ''}`
  const deleted = useHistoryDeletion(notFound && repositoryId ? { repositoryId } : null)
  const loading = isLoading || deleted.isLoading

  usePageBreadcrumb([{ label: 'Repository', to: '/repositories' }, ...(loading ? [{ label: '', pending: true }] : deleted.deletion ? [{ label: deleted.deletion.repository_name }] : scan
    ? [{ label: scan.repository.name, to: repositoryPath }, { label: scan.pr_number != null ? `#${scan.pr_number}` : 'Scan' }]
    : [{ label: 'Scan' }])])

  if (loading) return <div className="w-full"><PageHeading title={<Skeleton aria-hidden="true" className="h-7 w-72 max-w-full" />} description={<Skeleton aria-hidden="true" className="h-4 w-80 max-w-full" />} />
    <LoadingStatus label="Loading scan"><Skeleton className="h-6 w-64" /><Skeleton className="mt-4 h-40 w-full" /></LoadingStatus></div>
  if (deleted.deletion) return <DeletedHistory deletion={deleted.deletion} />
  if (!scan) {
    const back = { label: 'Back to the history', onClick: () => void navigate(withWorkspaceId(repositoryPath, workspaceId)) }
    return <div className="w-full">{notFound
      ? <StateView kind="not-found" title="This scan isn’t available" description="It may belong to another workspace, or its history was removed." action={back} />
      : <StateView kind="error" title="Couldn’t load this scan" description={error} action={{ label: 'Try again', onClick: refetch }} secondaryAction={back} />}</div>
  }

  // The notice waits for the connections, so it doesn't name a cause and then correct it.
  const gone = scan.repository.disconnected_at && !connections.isLoading ? goneBecause(scan.repository, connections.known) : null
  return <div className="w-full">
    <PageHeading title={<span className="[overflow-wrap:anywhere]" title={[scanTitle(scan), scan.pr_number != null && `#${scan.pr_number}`].filter(Boolean).join(' ')}><ScanHeading scan={scan} /></span>}
      description={<span className="flex flex-wrap items-center gap-x-1.5">
        <Link to={withWorkspaceId(repositoryPath, workspaceId)} className="underline underline-offset-2 [overflow-wrap:anywhere]">{scan.repository.name}</Link>
        <span aria-hidden="true">·</span><span>commit <code className="font-mono text-xs text-foreground">{shortSha(scan.head_sha)}</code></span>
        {scan.scanner_version && <><span aria-hidden="true">·</span><span>scanner {scan.scanner_version}</span></>}
      </span>} />
    {gone && <div className="mb-5"><StateNotice message={findings.length ? `${gone}, so this scan is read-only and full files can’t be opened. The flagged lines were saved with the scan.` : `${gone}, so this scan is read-only.`} /></div>}
    <div className="max-w-4xl">
      <ReviewEvidence scan={scan} findings={findings} loading={findingsLoading} error={findingsError} onRetry={refetch} noPullRequest />
    </div>
  </div>
}
