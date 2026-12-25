import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { historyKeys } from '@/libs/disconnected-history/hooks'
import { scanReviewKeys } from '@/libs/scan-reviews/hooks'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { repositoryMutationKeys, repositoryQueryKeys } from './query-keys'
import { authorizeGithub, closePullRequest, completeGithubLink, connectGithub, disconnectRepositoryConnection, getGithubAppStatus, getGithubAppVisibility, getGithubStatus, getPullRequestStatus, getReviewRequest, linkInstallation, listPendingInstallations, listRepositoryConnections, listReviewRequestFiles, listReviewRequests, mergePullRequest, reopenPullRequest, setLinkedRepositories, startGithubAppManifest, syncRepositoryConnection, unlinkGithub, type ConnectOptions, type StartGithubAppInput, type MergeInput, type PullRequestStatus, type RepositoryConnection, type ReviewRequest, type ReviewRequestFilters } from './index'

const IMPORT_POLL_MS = 3000
const IMPORT_WINDOW_MS = 2 * 60 * 1000
// Webhooks cannot reach a local server, so an open pull request page asks again.
const RUNNING_POLL_MS = 5000
const IDLE_POLL_MS = 30000

function errorMessage(error: unknown) { return error instanceof Error ? error.message : '' }

/** The server has not finished reading the repository list for a new connection. */
export function isFirstImport(connection: RepositoryConnection) {
  return !connection.lastSyncedAt && !connection.syncError && Date.now() - Date.parse(connection.connectedAt) < IMPORT_WINDOW_MS
}

/**
 * A just-connected account whose repositories are still having their first import. The server marks the
 * account synced as soon as it has read the repository list, before any pull request is imported.
 */
export function isNewlyConnected(connection: RepositoryConnection) {
  if (isFirstImport(connection)) return true
  return Date.now() - Date.parse(connection.connectedAt) < IMPORT_WINDOW_MS
    && connection.repositories.some((repository) => repository.isLinked && repository.syncStatus === 'syncing' && !repository.lastSyncedAt)
}

function isImporting(connection: RepositoryConnection) {
  return isFirstImport(connection) || connection.repositories.some((repo) => repo.syncStatus === 'syncing')
}

/** What a connections read says about which repositories Zentra can read, and how far their import is. */
const attachments = (connections: RepositoryConnection[]) => JSON.stringify(connections.map((connection) => [
  connection.id,
  connection.lastSyncedAt,
  connection.repositories.map((repository) => `${repository.id}:${repository.isLinked}:${repository.syncStatus}`),
]))

/**
 * The server reattaches a reconnected account's repositories in the background, and only this list is
 * polled. So when it shows a change, everything that says "disconnected" is read again.
 */
async function readConnections(queryClient: QueryClient, workspaceId: string) {
  const before = queryClient.getQueryData<RepositoryConnection[]>(repositoryQueryKeys.connections(workspaceId))
  const connections = await listRepositoryConnections(workspaceId)
  if (before && attachments(before) !== attachments(connections)) {
    for (const queryKey of [historyKeys.repositories(workspaceId), historyKeys.all(workspaceId), scanReviewKeys.all(workspaceId)]) {
      void queryClient.invalidateQueries({ queryKey })
    }
  }
  return connections
}

export function useGithubStatus() {
  const query = useQuery({ queryKey: repositoryQueryKeys.githubStatus(), queryFn: getGithubStatus })
  // If the status cannot be read, keep Connect available; clicking it reports the real error.
  return { configured: query.data?.configured ?? true, isLoading: query.isPending }
}

/** The one GitHub App of this installation, read through the selected workspace. `error` is set when the server could not read it (503). */
export function useGithubAppStatus() {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.githubAppStatus(workspaceId),
    queryFn: () => getGithubAppStatus(workspaceId),
    enabled: Boolean(workspaceId),
    retry: false,
    refetchOnWindowFocus: true,
  })
  return { status: query.data ?? null, isLoading: Boolean(workspaceId) && query.isPending, error: errorMessage(query.error), refetch: query.refetch }
}

const VISIBILITY_KEY = ['github-app-visibility'] as const

/** Whether accounts other than the App's own can install it. Asked on its own, so no page waits for GitHub. */
export function useGithubAppVisibility() {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: VISIBILITY_KEY, queryFn: () => getGithubAppVisibility(), staleTime: 5 * 60_000, retry: false })
  const recheck = useMutation({
    mutationFn: () => getGithubAppVisibility(true),
    onSuccess: (visibility) => queryClient.setQueryData(VISIBILITY_KEY, visibility),
  })
  return {
    visibility: query.data ?? (query.isError ? 'unknown' as const : null),
    isChecking: query.isFetching || recheck.isPending,
    recheck: () => recheck.mutate(),
  }
}

export function useStartGithubApp() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const mutation = useMutation({
    mutationKey: ['github-app', 'start', workspaceId],
    mutationFn: (input: StartGithubAppInput) => {
      if (!workspaceId) throw new Error('Choose a workspace before connecting GitHub.')
      return startGithubAppManifest(workspaceId, input)
    },
    onSuccess: (result) => {
      if (result.kind !== 'connected') return
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.githubAppStatus(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.connections(workspaceId) }),
      ])
    },
  })
  return { start: mutation.mutateAsync, isStarting: mutation.isPending, reset: mutation.reset }
}

export function usePendingInstallations(token: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.pendingInstallations(workspaceId, token),
    queryFn: () => listPendingInstallations(workspaceId, token),
    enabled: Boolean(workspaceId && token),
    retry: false,
  })
  return { installations: query.data ?? [], isLoading: query.isPending, error: query.error }
}

/** `watchAccess` keeps the list fresh while an admin may be changing the App's repository access on GitHub in another tab. */
export function useRepositoryConnections({ watchAccess = false }: { watchAccess?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: repositoryQueryKeys.connections(workspaceId),
    queryFn: () => readConnections(queryClient, workspaceId),
    enabled: Boolean(workspaceId),
    // Imports run on the server after connecting or linking, so keep polling until they settle.
    refetchInterval: (current) => watchAccess || current.state.data?.some(isImporting) ? IMPORT_POLL_MS : false,
    refetchOnWindowFocus: watchAccess ? 'always' : false,
  })
  return {
    connections: query.data ?? [],
    /** Null until a read has answered, so "none connected" isn't taken from a failed one. */
    known: query.data ?? null,
    isLoading: Boolean(workspaceId) && query.isPending,
    error: errorMessage(query.error),
    refetch: query.refetch,
  }
}

export function useRepositoryConnectionActions() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.githubAppStatus(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.connections(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.allReviewRequests(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: ['platform', 'github'] }),
  ])
  const connectMutation = useMutation({
    mutationKey: repositoryMutationKeys.connect(workspaceId),
    mutationFn: (options: ConnectOptions | undefined) => {
      if (!workspaceId) throw new Error('Choose a workspace before connecting GitHub.')
      return connectGithub(workspaceId, options)
    },
    onSuccess: refresh,
  })
  const linkInstallationMutation = useMutation({
    mutationKey: repositoryMutationKeys.linkInstallation(workspaceId),
    mutationFn: ({ token, installationId }: { token: string; installationId: number }) => linkInstallation(workspaceId, token, installationId),
    onSettled: refresh,
  })
  const syncMutation = useMutation({
    mutationKey: repositoryMutationKeys.sync(workspaceId),
    mutationFn: (connectionId: string) => syncRepositoryConnection(connectionId, workspaceId),
    onSettled: refresh,
  })
  const linkMutation = useMutation({
    mutationKey: repositoryMutationKeys.link(workspaceId),
    mutationFn: ({ connectionId, repositoryIds }: { connectionId: string; repositoryIds: string[] }) => setLinkedRepositories(connectionId, workspaceId, repositoryIds),
    onSettled: refresh,
  })
  const disconnectMutation = useMutation({
    mutationKey: repositoryMutationKeys.disconnect(workspaceId),
    mutationFn: (connectionId: string) => disconnectRepositoryConnection(connectionId, workspaceId),
    onSuccess: refresh,
  })
  return {
    connect: connectMutation.mutateAsync,
    isConnecting: connectMutation.isPending,
    linkInstallation: linkInstallationMutation.mutateAsync,
    linkingInstallationId: linkInstallationMutation.isPending ? linkInstallationMutation.variables.installationId : null,
    sync: syncMutation.mutateAsync,
    setLinkedRepositories: linkMutation.mutateAsync,
    isLinking: linkMutation.isPending,
    disconnect: disconnectMutation.mutateAsync,
    isDisconnecting: disconnectMutation.isPending,
  }
}

export function useReviewRequests(filters: ReviewRequestFilters) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.reviewRequests(workspaceId, filters),
    queryFn: () => listReviewRequests(workspaceId, filters),
    enabled: Boolean(workspaceId),
  })
  return {
    requests: query.data ?? [],
    isLoading: Boolean(workspaceId) && query.isPending,
    error: errorMessage(query.error),
    refetch: query.refetch,
  }
}

export function useReviewRequest(id: string | undefined) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.reviewRequest(workspaceId, id ?? ''),
    queryFn: () => getReviewRequest(id!, workspaceId, { includeFiles: false }),
    enabled: Boolean(workspaceId && id),
    // Coming from a list, the title, state, author and branches are already known: show them while the files load.
    placeholderData: () => {
      const lists = queryClient.getQueriesData<ReviewRequest[]>({ queryKey: [...repositoryQueryKeys.allReviewRequests(workspaceId), 'list'] })
      for (const [, requests] of lists) {
        const found = requests?.find((item) => item.id === id)
        if (found) return { ...found, files: [] }
      }
      return undefined
    },
  })
  return {
    request: query.data ?? null,
    /** The summary from a list, still waiting for the files. */
    isPartial: query.isPlaceholderData,
    isLoading: Boolean(workspaceId && id) && query.isPending,
    error: errorMessage(query.error),
  }
}

export function useReviewRequestFiles(id: string | undefined, options: { enabled: boolean }) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.reviewRequestFiles(workspaceId, id ?? ''),
    queryFn: () => listReviewRequestFiles(id!, workspaceId),
    enabled: Boolean(workspaceId && id && options.enabled),
  })
  return {
    files: query.data ?? [],
    isLoading: Boolean(workspaceId && id && options.enabled) && query.isPending,
    error: errorMessage(query.error),
    refetch: query.refetch,
  }
}

export function isRunning(status: PullRequestStatus) {
  return status.checksState === 'pending' || status.checks.some((check) => check.status === 'queued' || check.status === 'in_progress')
}

export function usePullRequestStatus(id: string | undefined) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.pullRequestStatus(workspaceId, id ?? ''),
    queryFn: () => getPullRequestStatus(id!, workspaceId),
    enabled: Boolean(workspaceId && id),
    retry: false,
    refetchInterval: (current) => {
      const status = current.state.data
      if (!status || status.state !== 'open') return false
      return isRunning(status) || status.mergeable === 'unknown' ? RUNNING_POLL_MS : IDLE_POLL_MS
    },
  })
  // The server refreshed its imported copy (new commits, or closed on GitHub), so reload what the page shows.
  const stale = query.data?.stale
  const updatedAt = query.dataUpdatedAt
  useEffect(() => {
    if (stale) void queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.allReviewRequests(workspaceId) })
  }, [stale, updatedAt, queryClient, workspaceId])
  return { status: query.data ?? null, isLoading: Boolean(workspaceId && id) && query.isPending, error: errorMessage(query.error), refetch: query.refetch }
}

export function usePullRequestActions(id: string) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const statusKey = repositoryQueryKeys.pullRequestStatus(workspaceId, id)
  const settled = async () => {
    // A first status request still on its way predates this change, and would otherwise be reused as the answer.
    await queryClient.cancelQueries({ queryKey: statusKey })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: statusKey }),
      queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.allReviewRequests(workspaceId) }),
      queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.connections(workspaceId) }),
    ])
  }
  const store = (status: PullRequestStatus) => queryClient.setQueryData(statusKey, status)
  const merge = useMutation({ mutationFn: (input: MergeInput) => mergePullRequest(id, workspaceId, input), onSuccess: store, onSettled: settled })
  const close = useMutation({ mutationFn: () => closePullRequest(id, workspaceId), onSuccess: store, onSettled: settled })
  const reopen = useMutation({ mutationFn: () => reopenPullRequest(id, workspaceId), onSuccess: store, onSettled: settled })
  const authorize = useMutation({
    mutationFn: () => authorizeGithub(id, workspaceId),
    onSuccess: async (result) => {
      if (result.kind === 'redirect') window.location.assign(result.url)
      else await settled()
    },
  })
  const completeLink = useMutation({ mutationFn: ({ code, state }: { code: string; state: string }) => completeGithubLink(code, state), onSettled: settled })
  const unlink = useMutation({ mutationFn: unlinkGithub, onSettled: settled })
  return {
    merge: merge.mutateAsync, isMerging: merge.isPending,
    close: close.mutateAsync, isClosing: close.isPending,
    reopen: reopen.mutateAsync, isReopening: reopen.isPending,
    authorize: authorize.mutateAsync, isAuthorizing: authorize.isPending || authorize.data?.kind === 'redirect',
    completeLink: completeLink.mutateAsync, isCompletingLink: completeLink.isPending,
    unlink: unlink.mutateAsync, isUnlinking: unlink.isPending,
  }
}
