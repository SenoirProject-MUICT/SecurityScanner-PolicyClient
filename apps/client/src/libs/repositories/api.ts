import { apiRequest, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import type { AppVisibility, ChangedFile, GithubAppStatus, PendingInstallation, PullRequestAction, PullRequestStatus, RepositoryConnection, RepositoryIntegrationRepository, ReviewRequest, ReviewRequestDetail } from './types'

export const apiRepositoryIntegration: RepositoryIntegrationRepository = {
  listConnections(workspaceId) {
    return apiRequest<RepositoryConnection[]>(`${ApiRoute.repositoryConnections.collection}?${queryString({ workspace_id: workspaceId })}`)
  },
  getStatus() {
    return apiRequest<{ configured: boolean }>(ApiRoute.integrations.githubStatus)
  },
  getAppStatus(workspaceId) {
    return apiRequest<GithubAppStatus>(`${ApiRoute.integrations.githubAppStatus}?${queryString({ workspace_id: workspaceId })}`)
  },
  async getAppVisibility(refresh) {
    const query = refresh ? `?${queryString({ refresh: 'true' })}` : ''
    return (await apiRequest<{ visibility: AppVisibility }>(`${ApiRoute.integrations.githubAppVisibility}${query}`)).visibility
  },
  async startAppManifest(workspaceId, input) {
    const data: Record<string, unknown> = { workspaceId, target: input.target }
    if (input.target === 'organization') data.organization = input.organization
    if (input.confirmReplace) data.confirmReplace = true
    const { postUrl, manifest } = await apiRequest<{ postUrl: string; manifest: unknown }>(ApiRoute.integrations.githubAppManifest, { method: HttpMethod.Post, data })
    return { kind: 'form', postUrl, manifest: JSON.stringify(manifest) }
  },
  async connect(workspaceId, options) {
    const params: Record<string, string> = { workspace_id: workspaceId }
    if (options?.newAccount) params.new_account = 'true'
    const { url } = await apiRequest<{ url: string }>(`${ApiRoute.integrations.githubInstallUrl}?${queryString(params)}`)
    return { kind: 'redirect', url }
  },
  listPendingInstallations(workspaceId, token) {
    return apiRequest<PendingInstallation[]>(`${ApiRoute.integrations.githubPendingInstallations}?${queryString({ workspace_id: workspaceId, token })}`)
  },
  linkInstallation(workspaceId, token, installationId) {
    return apiRequest<RepositoryConnection>(`${ApiRoute.integrations.githubPendingInstallations}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: { token, installationId } })
  },
  sync(connectionId, workspaceId) {
    return apiRequest<RepositoryConnection>(`${ApiRoute.repositoryConnections.sync(connectionId)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post })
  },
  setLinkedRepositories(connectionId, workspaceId, repositoryIds) {
    return apiRequest<RepositoryConnection>(`${ApiRoute.repositoryConnections.linkedRepositories(connectionId)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Put, data: { repositoryIds } })
  },
  async disconnect(connectionId, workspaceId) {
    await apiRequest<void>(`${ApiRoute.repositoryConnections.item(connectionId)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Delete })
  },
  listReviewRequests(workspaceId, filters) {
    const params: Record<string, string> = { workspace_id: workspaceId, state: filters.state }
    if (filters.repositoryId) params.repository_id = filters.repositoryId
    return apiRequest<ReviewRequest[]>(`${ApiRoute.reviewRequests.collection}?${queryString(params)}`)
  },
  getReviewRequest(id, workspaceId, options) {
    const params: Record<string, string> = { workspace_id: workspaceId }
    if (options?.includeFiles === false) params.include_files = 'false'
    return apiRequest<ReviewRequestDetail>(`${ApiRoute.reviewRequests.item(id)}?${queryString(params)}`)
  },
  listReviewRequestFiles(id, workspaceId) {
    return apiRequest<ChangedFile[]>(`${ApiRoute.reviewRequests.files(id)}?${queryString({ workspace_id: workspaceId })}`)
  },
  getPullRequestStatus(id, workspaceId) {
    return apiRequest<PullRequestStatus>(`${ApiRoute.reviewRequests.status(id)}?${queryString({ workspace_id: workspaceId })}`)
  },
  mergePullRequest(id, workspaceId, input) {
    return act(id, workspaceId, 'merge', input)
  },
  closePullRequest(id, workspaceId) {
    return act(id, workspaceId, 'close')
  },
  reopenPullRequest(id, workspaceId) {
    return act(id, workspaceId, 'reopen')
  },
  async authorizeGithub(id, workspaceId) {
    const { url } = await apiRequest<{ url: string }>(`${ApiRoute.integrations.githubUserAuthorizeUrl}?${queryString({ workspace_id: workspaceId, request_id: id })}`)
    return { kind: 'redirect', url }
  },
  completeGithubLink(code, state) {
    return apiRequest<{ login: string }>(ApiRoute.integrations.githubUser, { method: HttpMethod.Post, data: { code, state } })
  },
  async unlinkGithub() {
    await apiRequest<void>(ApiRoute.integrations.githubUser, { method: HttpMethod.Delete })
  },
}

function act(id: string, workspaceId: string, action: PullRequestAction, data?: object) {
  return apiRequest<PullRequestStatus>(`${ApiRoute.reviewRequests.action(id, action)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data })
}
