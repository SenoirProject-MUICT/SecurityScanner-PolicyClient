import { useMemo } from 'react'
import { toast } from 'sonner'
import { useIsMutating, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { overviewQueryKeys } from '@/libs/overview/hooks'
import { useAuth } from '@/stores/auth-store'
import { useRepositoryConnections, useReviewRequests } from '@/libs/repositories/hooks'
import { useWorkspaceMembers } from '@/libs/workspaces/hooks'
import { useDisconnectedRepositories } from '@/libs/disconnected-history/hooks'
import { apiScanReviewRepository } from './api'
import { mockScanReviewRepository } from './mock'
import { highestSeverity } from './format'
import type { ReviewFile, ReviewDecisionInput, ReviewListQuery, ReviewStatus, RiskTypeInput, ScanReview } from './types'

const repository = useRuntimeModeStore.getState().isProd ? apiScanReviewRepository : mockScanReviewRepository

export const getScanReview = (workspaceId: string, reviewId: string) => repository.get(workspaceId, reviewId)

export const scanReviewKeys = {
  all: (workspaceId: string) => ['scan-reviews', workspaceId] as const,
  list: (workspaceId: string, status: ReviewStatus) => ['scan-reviews', workspaceId, 'list', status] as const,
  detail: (workspaceId: string, id: string) => ['scan-reviews', workspaceId, 'detail', id] as const,
  events: (workspaceId: string, id: string) => ['scan-reviews', workspaceId, 'detail', id, 'events'] as const,
  counts: (workspaceId: string) => ['scan-reviews', workspaceId, 'counts'] as const,
  approval: (workspaceId: string, id: string) => ['scan-reviews', workspaceId, 'detail', id, 'approval'] as const,
  settings: (workspaceId: string) => ['scan-reviews', workspaceId, 'settings'] as const,
  saveSettings: (workspaceId: string) => ['scan-reviews', workspaceId, 'save-settings'] as const,
  riskTypes: (workspaceId: string) => ['scan-risk-types', workspaceId] as const,
  scanRun: (workspaceId: string, scanRunId: string) => ['scan-reviews', workspaceId, 'scan', scanRunId] as const,
  file: (workspaceId: string, reviewId: string, path: string) => ['scan-reviews', workspaceId, 'detail', reviewId, 'file', path] as const,
  findings: (workspaceId: string, scanRunId: string) => ['scan-reviews', workspaceId, 'scan', scanRunId, 'findings'] as const,
}

const message = (error: unknown) => error instanceof Error ? error.message : ''
const isStalled = (review: ScanReview | undefined, readAt: number) => review?.github_state === 'pending' && readAt - Date.parse(review.github_updated_at ?? '') > 60_000

export function useScanReviewList(status: ReviewStatus, { enabled = true }: { enabled?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: scanReviewKeys.list(workspaceId, status), queryFn: () => repository.list(workspaceId, { status } satisfies ReviewListQuery), enabled: Boolean(workspaceId) && enabled })
  return { reviews: query.data?.reviews ?? [], incomplete: query.data ? !query.data.complete : false, isLoading: Boolean(workspaceId) && enabled && query.isPending, error: message(query.error), refetch: query.refetch }
}

/** How many reviews are finished; null until the server has answered. */
export function useCompletedReviewCount() {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: scanReviewKeys.counts(workspaceId), queryFn: () => repository.counts(workspaceId), enabled: Boolean(workspaceId) })
  return query.data?.completed ?? null
}

/** Who may review: active security admins and owners, with their open counts (the same rule the server assigns by). */
export function useReviewers(openReviews: ScanReview[]) {
  const { members, isLoading } = useWorkspaceMembers()
  const reviewers = useMemo(() => members
    .filter((member) => member.userId && member.status === 'active' && (member.role === 'owner' || member.role === 'security_admin'))
    .map((member) => ({ userId: member.userId!, name: member.name || member.email, avatarUrl: member.avatarUrl ?? null, open: openReviews.filter((review) => review.assignee_id === member.userId).length })), [members, openReviews])
  const fewest = reviewers.length ? Math.min(...reviewers.map((reviewer) => reviewer.open)) : 0
  const nameOf = (userId: string | null) => userId ? members.find((member) => member.userId === userId)?.name ?? 'Someone' : 'Nobody'
  return { reviewers, fewest, nameOf, isLoading }
}

/** Repository names and pull request titles for the reviews on screen. */
export function useReviewContext() {
  const { connections, known: knownConnections, isLoading: connectionsLoading } = useRepositoryConnections()
  const { requests } = useReviewRequests({ repositoryId: null, state: 'all' })
  const { repositories: disconnected, isLoading: disconnectedLoading } = useDisconnectedRepositories()
  return useMemo(() => {
    const repos = new Map(connections.flatMap((connection) => connection.repositories).map((repo) => [repo.id, repo]))
    const titles = new Map(requests.map((request) => [`${request.repositoryId}#${request.number}`, request]))
    return {
      disconnected,
      disconnectedLoading,
      knownConnections,
      connectionsLoading,
      repositoryName: (review: ScanReview) => {
        const gone = disconnected.find((repo) => repo.id === review.repository_id)
        return gone ? `${gone.name}, disconnected` : repos.get(review.repository_id)?.name ?? 'Repository'
      },
      repositoryList: [...repos.values()].filter((repo) => repo.isLinked).map((repo) => ({ id: repo.id, name: repo.name })),
      title: (review: ScanReview) => titles.get(`${review.repository_id}#${review.pr_number}`)?.title ?? review.pr_title ?? (review.pr_number ? 'Pull request' : 'Scan'),
      requestOf: (review: ScanReview) => titles.get(`${review.repository_id}#${review.pr_number}`) ?? null,
    }
  }, [connections, requests, disconnected, disconnectedLoading, knownConnections, connectionsLoading])
}

export function useScanReview(reviewId: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const enabled = Boolean(workspaceId && reviewId)
  const review = useQuery({
    queryKey: scanReviewKeys.detail(workspaceId, reviewId), queryFn: () => repository.get(workspaceId, reviewId), enabled,
    // Follow a decision on its way to GitHub; slow down once it is taking long.
    refetchInterval: ({ state }) => state.data?.github_state !== 'pending' ? false : isStalled(state.data, state.dataUpdatedAt) ? 15_000 : 2_000,
  })
  const events = useQuery({ queryKey: scanReviewKeys.events(workspaceId, reviewId), queryFn: () => repository.events(workspaceId, reviewId), enabled })
  // Always the current scan: it is what a save approves, also for a review that already has a decision.
  const scanRunId = review.data?.scan_run_id ?? ''
  const repositoryId = review.data?.repository_id ?? ''
  const scan = useQuery({ queryKey: scanReviewKeys.scanRun(workspaceId, scanRunId), queryFn: () => repository.scanRun(workspaceId, repositoryId, scanRunId), enabled: enabled && Boolean(scanRunId) })
  const findings = useQuery({ queryKey: scanReviewKeys.findings(workspaceId, scanRunId), queryFn: () => repository.findings(workspaceId, scanRunId), enabled: enabled && Boolean(scanRunId) })
  return {
    review: review.data, deliveryStalled: isStalled(review.data, review.dataUpdatedAt), scanRunId: scanRunId || null, events: events.data ?? [], scan: scan.data?.run ?? null, scanLookupIncomplete: Boolean(scan.data && !scan.data.run && !scan.data.complete), findings: findings.data ?? [],
    suggestedSeverity: review.data?.suggested_severity ?? highestSeverity(findings.data ?? []),
    isLoading: enabled && review.isPending, evidenceLoading: findings.isPending || scan.isPending,
    error: message(review.error), errorStatus: (review.error as { status?: number } | null)?.status ?? null, evidenceError: message(findings.error),
    refetch: () => { void review.refetch(); void events.refetch(); void scan.refetch(); void findings.refetch() },
  }
}

export function useRiskTypes({ enabled = true }: { enabled?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: scanReviewKeys.riskTypes(workspaceId), queryFn: () => repository.riskTypes(workspaceId), enabled: Boolean(workspaceId) && enabled })
  return { catalogue: query.data ?? null, types: query.data?.types ?? [], isLoading: Boolean(workspaceId) && enabled && query.isPending, error: message(query.error), refetch: query.refetch }
}

export function useScanReviewActions() {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { user } = useAuth()
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: scanReviewKeys.all(workspaceId) }),
    queryClient.invalidateQueries({ queryKey: overviewQueryKeys.all(workspaceId) }),
  ])
  const take = useMutation({ mutationFn: (reviewId: string) => repository.take(workspaceId, reviewId), onSettled: refresh })
  const assign = useMutation({ mutationFn: ({ reviewId, userId }: { reviewId: string; userId: string }) => repository.assign(workspaceId, reviewId, userId), onSettled: refresh })
  const save = useMutation({ mutationFn: ({ reviewId, input }: { reviewId: string; input: ReviewDecisionInput }) => repository.saveDecision(workspaceId, reviewId, input), onSettled: refresh })
  const sendToGithub = useMutation({ mutationFn: (reviewId: string) => repository.sendToGithub(workspaceId, reviewId), onSettled: refresh })
  const addRiskType = useMutation({ mutationFn: (input: RiskTypeInput) => repository.addRiskType(workspaceId, input), onSettled: () => queryClient.invalidateQueries({ queryKey: scanReviewKeys.riskTypes(workspaceId) }) })
  const removeRiskType = useMutation({ mutationFn: (key: string) => repository.removeRiskType(workspaceId, key), onSettled: () => queryClient.invalidateQueries({ queryKey: scanReviewKeys.riskTypes(workspaceId) }) })
  return { currentUserId: user?.id ?? null, take, assign, save, sendToGithub, addRiskType, removeRiskType }
}

/** What the evidence panel knows about one file's full text. */
export type FileView =
  | { state: 'loading' }
  | { state: 'ready'; file: ReviewFile }
  | { state: 'rate-limited'; retryAfterSeconds: number | null; retry: () => void }
  | { state: 'failed'; message: string; retry: () => void }

/** Reads each flagged file's full text from the server (GitHub, never stored), one request per file. */
export function useReviewFiles(reviewId: string, paths: string[]) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const results = useQueries({
    queries: paths.map((path) => ({
      queryKey: scanReviewKeys.file(workspaceId, reviewId, path),
      queryFn: () => repository.file(workspaceId, reviewId, path),
      enabled: Boolean(workspaceId && reviewId),
      // A rate limit asks for a wait; retrying at once would only extend it.
      retry: (count: number, error: unknown) => !(error instanceof ApiError && (error.status === 429 || error.status === 404)) && count < 1,
      staleTime: 60_000,
    })),
  })
  const files: Record<string, FileView> = {}
  paths.forEach((path, index) => {
    const result = results[index]!
    const retry = () => void result.refetch()
    if (result.data) files[path] = { state: 'ready', file: result.data }
    else if (result.error instanceof ApiError && result.error.status === 429) files[path] = { state: 'rate-limited', retryAfterSeconds: result.error.retryAfterSeconds ?? null, retry }
    else if (result.error) files[path] = { state: 'failed', message: message(result.error) || 'Couldn’t load the file.', retry }
    else files[path] = { state: 'loading' }
  })
  return files
}

/** Whether the viewer may mark this review safe. Unknown (loading or failed) leaves the choice to the server. */
export function useReviewApproval(reviewId: string) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  return useQuery({ queryKey: scanReviewKeys.approval(workspaceId, reviewId), queryFn: () => repository.approval(workspaceId, reviewId), enabled: Boolean(workspaceId && reviewId) })
}

export function useReviewSettings() {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: scanReviewKeys.settings(workspaceId), queryFn: () => repository.settings(workspaceId), enabled: Boolean(workspaceId) })
  const saveKey = scanReviewKeys.saveSettings(workspaceId)
  // The callbacks live on the mutation, not on a component, so leaving the page neither drops the
  // change nor silences a failure.
  const save = useMutation({
    mutationKey: saveKey,
    mutationFn: (allow_self_approval: boolean) => askBeforeClosing(repository.saveSettings(workspaceId, { allow_self_approval })),
    onSuccess: async (stored) => {
      await queryClient.cancelQueries({ queryKey: scanReviewKeys.settings(workspaceId) })
      queryClient.setQueryData(scanReviewKeys.settings(workspaceId), stored)
    },
    onError: (error) => toast.error('Could not change who can approve pull requests', { description: error.message }),
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: scanReviewKeys.all(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: overviewQueryKeys.all(workspaceId) }),
      ])
    },
  })
  // Read from the shared cache, so a page opened while an earlier one is still saving says so too.
  const saving = useIsMutating({ mutationKey: saveKey }) > 0
  return { settings: query.data ?? null, failed: query.isError, refetch: query.refetch, save: save.mutate, saving }
}

/** A reload or a closed tab can cancel a request that has not reached the server yet, so the browser asks first. */
async function askBeforeClosing<T>(request: Promise<T>) {
  const ask = (event: BeforeUnloadEvent) => event.preventDefault()
  window.addEventListener('beforeunload', ask)
  try { return await request } finally { window.removeEventListener('beforeunload', ask) }
}
