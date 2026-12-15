import { NavLink } from 'react-router'
import { BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { useReviewRequest } from '@/libs/repositories/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

/** Workspace › repository name › pull request, once the pull request is known. */
export default function PullRequestCrumbs({ workspaceId, repositoryId, requestId }: { workspaceId: string; repositoryId: string; requestId: string }) {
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
