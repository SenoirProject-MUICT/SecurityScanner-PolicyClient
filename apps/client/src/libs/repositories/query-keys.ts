import type { ReviewRequestFilters } from './types'

export const repositoryQueryKeys = {
  githubStatus: () => ['github-status'] as const,
  githubAppStatus: (workspaceId: string) => ['github-app-status', workspaceId] as const,
  pendingInstallations: (workspaceId: string, token: string) => ['github-pending-installations', workspaceId, token] as const,
  connections: (workspaceId: string) => ['repository-connections', workspaceId] as const,
  allReviewRequests: (workspaceId: string) => ['review-requests', workspaceId] as const,
  reviewRequests: (workspaceId: string, filters: ReviewRequestFilters) => ['review-requests', workspaceId, 'list', filters.repositoryId ?? 'all', filters.state] as const,
  reviewRequest: (workspaceId: string, id: string) => ['review-requests', workspaceId, 'detail', id] as const,
  reviewRequestFiles: (workspaceId: string, id: string) => ['review-requests', workspaceId, 'detail', id, 'files'] as const,
  pullRequestStatus: (workspaceId: string, id: string) => ['pull-request-status', workspaceId, id] as const,
}

export const repositoryMutationKeys = {
  connect: (workspaceId: string) => ['repository-connections', 'connect', workspaceId] as const,
  linkInstallation: (workspaceId: string) => ['repository-connections', 'link-installation', workspaceId] as const,
  sync: (workspaceId: string) => ['repository-connections', 'sync', workspaceId] as const,
  link: (workspaceId: string) => ['repository-connections', 'link', workspaceId] as const,
  disconnect: (workspaceId: string) => ['repository-connections', 'disconnect', workspaceId] as const,
}
