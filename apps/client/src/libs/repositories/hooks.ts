import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { repositoryMutationKeys, repositoryQueryKeys } from './query-keys'
import { connectGithub, disconnectRepositoryConnection, getGithubStatus, getReviewRequest, linkInstallation, listPendingInstallations, listRepositoryConnections, listReviewRequests, setLinkedRepositories, syncRepositoryConnection, type ConnectOptions, type RepositoryConnection, type ReviewRequestFilters } from './index'

const IMPORT_POLL_MS = 3000
const IMPORT_WINDOW_MS = 2 * 60 * 1000

function errorMessage(error: unknown) { return error instanceof Error ? error.message : '' }

/** The server has not finished reading the repository list for a new connection. */
export function isFirstImport(connection: RepositoryConnection) {
  return !connection.lastSyncedAt && !connection.syncError && Date.now() - Date.parse(connection.connectedAt) < IMPORT_WINDOW_MS
}

function isImporting(connection: RepositoryConnection) {
  return isFirstImport(connection) || connection.repositories.some((repo) => repo.syncStatus === 'syncing')
}

export function useGithubStatus() {
  const query = useQuery({ queryKey: repositoryQueryKeys.githubStatus(), queryFn: getGithubStatus })
  // If the status cannot be read, keep Connect available; clicking it reports the real error.
  return { configured: query.data?.configured ?? true, isLoading: query.isPending }
}

export function usePendingInstallations(token: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.pendingInstallations(workspaceId, token),
    queryFn: () => listPendingInstallations(workspaceId, token),
    enabled: Boolean(workspaceId && token),
    retry: false,
  })
  return { installations: query.data ?? [], isLoading: query.isPending, error: errorMessage(query.error) }
}

/** `watchAccess` keeps the list fresh while an admin may be changing the App's repository access on GitHub in another tab. */
export function useRepositoryConnections({ watchAccess = false }: { watchAccess?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.connections(workspaceId),
    queryFn: () => listRepositoryConnections(workspaceId),
    enabled: Boolean(workspaceId),
    // Imports run on the server after connecting or linking, so keep polling until they settle.
    refetchInterval: (current) => watchAccess || current.state.data?.some(isImporting) ? IMPORT_POLL_MS : false,
    refetchOnWindowFocus: watchAccess ? 'always' : false,
  })
  return {
    connections: query.data ?? [],
    isLoading: Boolean(workspaceId) && query.isPending,
    error: errorMessage(query.error),
  }
}

export function useRepositoryConnectionActions() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.connections(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: repositoryQueryKeys.allReviewRequests(workspaceId) }),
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
    syncingConnectionId: syncMutation.isPending ? syncMutation.variables : null,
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
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({
    queryKey: repositoryQueryKeys.reviewRequest(workspaceId, id ?? ''),
    queryFn: () => getReviewRequest(id!, workspaceId),
    enabled: Boolean(workspaceId && id),
  })
  return {
    request: query.data ?? null,
    isLoading: Boolean(workspaceId && id) && query.isPending,
    error: errorMessage(query.error),
  }
}
