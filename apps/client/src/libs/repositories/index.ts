import { mockRepositoryIntegration } from './mock'
import { apiRepositoryIntegration } from './api'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import type { AppVisibility, ChangedFile, GithubAppStatus, StartGithubAppInput, StartGithubAppResult, ConnectOptions, ConnectResult, MergeInput, PendingInstallation, PullRequestStatus, RepositoryConnection, ReviewRequest, ReviewRequestDetail, ReviewRequestFilters } from './types'

export type * from './types'

const isProd = useRuntimeModeStore.getState().isProd
const repository = isProd ? apiRepositoryIntegration : mockRepositoryIntegration

export const listRepositoryConnections = (workspaceId: string): Promise<RepositoryConnection[]> => repository.listConnections(workspaceId)
export const getGithubStatus = (): Promise<{ configured: boolean }> => repository.getStatus()
export const getGithubAppStatus = (workspaceId: string): Promise<GithubAppStatus> => repository.getAppStatus(workspaceId)
export const getGithubAppVisibility = (refresh = false): Promise<AppVisibility> => repository.getAppVisibility(refresh)
export const startGithubAppManifest = (workspaceId: string, input: StartGithubAppInput): Promise<StartGithubAppResult> => repository.startAppManifest(workspaceId, input)
export const connectGithub = (workspaceId: string, options?: ConnectOptions): Promise<ConnectResult> => repository.connect(workspaceId, options)
export const listPendingInstallations = (workspaceId: string, token: string): Promise<PendingInstallation[]> => repository.listPendingInstallations(workspaceId, token)
export const linkInstallation = (workspaceId: string, token: string, installationId: number): Promise<RepositoryConnection> => repository.linkInstallation(workspaceId, token, installationId)
export const syncRepositoryConnection = (connectionId: string, workspaceId: string): Promise<RepositoryConnection> => repository.sync(connectionId, workspaceId)
export const setLinkedRepositories = (connectionId: string, workspaceId: string, repositoryIds: string[]): Promise<RepositoryConnection> => repository.setLinkedRepositories(connectionId, workspaceId, repositoryIds)
export const disconnectRepositoryConnection = (connectionId: string, workspaceId: string): Promise<void> => repository.disconnect(connectionId, workspaceId)
export const listReviewRequests = (workspaceId: string, filters: ReviewRequestFilters): Promise<ReviewRequest[]> => repository.listReviewRequests(workspaceId, filters)
export const getReviewRequest = (id: string, workspaceId: string, options?: { includeFiles?: boolean }): Promise<ReviewRequestDetail> => repository.getReviewRequest(id, workspaceId, options)
export const listReviewRequestFiles = (id: string, workspaceId: string): Promise<ChangedFile[]> => repository.listReviewRequestFiles(id, workspaceId)
export const getPullRequestStatus = (id: string, workspaceId: string): Promise<PullRequestStatus> => repository.getPullRequestStatus(id, workspaceId)
export const mergePullRequest = (id: string, workspaceId: string, input: MergeInput): Promise<PullRequestStatus> => repository.mergePullRequest(id, workspaceId, input)
export const closePullRequest = (id: string, workspaceId: string): Promise<PullRequestStatus> => repository.closePullRequest(id, workspaceId)
export const reopenPullRequest = (id: string, workspaceId: string): Promise<PullRequestStatus> => repository.reopenPullRequest(id, workspaceId)
export const authorizeGithub = (id: string, workspaceId: string) => repository.authorizeGithub(id, workspaceId)
export const completeGithubLink = (code: string, state: string) => repository.completeGithubLink(code, state)
export const unlinkGithub = () => repository.unlinkGithub()
