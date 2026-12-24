import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { apiHistoryRepository } from './api'
import { mockHistoryRepository } from './mock'
import type { OutcomeFilter } from './types'

const repository = useRuntimeModeStore.getState().isProd ? apiHistoryRepository : mockHistoryRepository

export const HISTORY_PAGE_SIZE = 25

export const historyKeys = {
  all: (workspaceId: string) => ['disconnected-history', workspaceId] as const,
  // Under the connections key, so connecting, disconnecting and syncing read this list again.
  repositories: (workspaceId: string) => ['repository-connections', workspaceId, 'disconnected'] as const,
  scans: (workspaceId: string, repositoryId: string, outcome: OutcomeFilter | null) => ['disconnected-history', workspaceId, 'scans', repositoryId, outcome] as const,
  counts: (workspaceId: string, repositoryId: string) => ['disconnected-history', workspaceId, 'counts', repositoryId] as const,
  scan: (workspaceId: string, scanId: string) => ['disconnected-history', workspaceId, 'scan', scanId] as const,
  findings: (workspaceId: string, scanId: string) => ['disconnected-history', workspaceId, 'scan', scanId, 'findings'] as const,
}

const message = (error: unknown) => error instanceof Error ? error.message : ''

export function useDisconnectedRepositories({ enabled = true }: { enabled?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: historyKeys.repositories(workspaceId), queryFn: () => repository.disconnectedRepositories(workspaceId), enabled: Boolean(workspaceId) && enabled })
  return { repositories: query.data ?? [], isLoading: Boolean(workspaceId) && enabled && query.isPending, error: message(query.error), refetch: query.refetch }
}

/** The totals of a repository's kept scans; an empty ID asks for nothing. */
export function useScanCounts(repositoryId: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enabled = Boolean(workspaceId && repositoryId)
  const query = useQuery({ queryKey: historyKeys.counts(workspaceId, repositoryId), queryFn: () => repository.counts(workspaceId, repositoryId), enabled })
  return { data: query.data, isLoading: enabled && query.isPending, isError: query.isError, refetch: query.refetch }
}

/** A repository's scans, a page at a time, with the totals for each filter. */
export function useScanHistory(repositoryId: string, outcome: OutcomeFilter | null) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enabled = Boolean(workspaceId && repositoryId)
  const pages = useInfiniteQuery({
    queryKey: historyKeys.scans(workspaceId, repositoryId, outcome),
    queryFn: ({ pageParam }) => repository.scans(workspaceId, repositoryId, { offset: pageParam, limit: HISTORY_PAGE_SIZE, outcome }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => last.length < HISTORY_PAGE_SIZE ? undefined : all.reduce((sum, page) => sum + page.length, 0),
    enabled,
  })
  const counts = useScanCounts(repositoryId)
  return {
    scans: pages.data?.pages.flat() ?? [],
    counts: counts.data ?? null,
    isLoading: enabled && pages.isPending,
    error: message(pages.error),
    hasMore: pages.hasNextPage,
    isLoadingMore: pages.isFetchingNextPage,
    loadMore: () => void pages.fetchNextPage(),
    refetch: () => { void pages.refetch(); void counts.refetch() },
  }
}

export function useKeptScan(scanId: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enabled = Boolean(workspaceId && scanId)
  const notFound = (error: unknown) => (error as { status?: number } | null)?.status === 404
  const retry = (count: number, error: unknown) => !notFound(error) && count < 1
  const scan = useQuery({ queryKey: historyKeys.scan(workspaceId, scanId), queryFn: () => repository.scan(workspaceId, scanId), enabled, retry })
  const findings = useQuery({ queryKey: historyKeys.findings(workspaceId, scanId), queryFn: () => repository.findings(workspaceId, scanId), enabled, retry })
  return {
    scan: scan.data ?? null,
    isLoading: enabled && scan.isPending,
    notFound: notFound(scan.error),
    error: message(scan.error),
    findings: findings.data ?? [],
    findingsLoading: enabled && findings.isPending,
    findingsError: message(findings.error),
    refetch: () => { void scan.refetch(); void findings.refetch() },
  }
}
