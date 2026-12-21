import { useQuery } from '@tanstack/react-query'
import { ApiError, apiRequest, queryString } from '@/libs/api/client'
import type { components, paths } from '@/libs/api/scanner.generated'
import { listWorkspaceMembers } from '@/libs/workspaces'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import type { ReviewRequest } from './types'
import { mockChecks, mockFindings, mockScans } from './mock-scanner'

type GetJson<Path extends keyof paths> = paths[Path]['get']['responses'][200] extends {
  content: { 'application/json': infer Data }
} ? Data : never

export type ScanRun = components['schemas']['ScanRun']
export type CheckJob = components['schemas']['CheckJob']
export type CheckStep = components['schemas']['CheckStep']
export type ScanFinding = components['schemas']['ScanFinding']
export type Verdict = NonNullable<ScanRun['verdict']> | 'scanning'
export const verdictLabels: Record<Verdict, string> = {
  allow: 'Allowed',
  review: 'Needs review',
  block: 'Blocked',
  error: 'Scan error',
  scanning: 'Scanning',
  nothing_to_scan: 'Nothing to scan',
}
type Checks = GetJson<'/api/v1/review-requests/{request_id}/checks'>
type Reviews = GetJson<'/api/v1/workspaces/{workspace_id}/scan-reviews'>

const production = useRuntimeModeStore.getState().isProd
const PAGE_SIZE = 100
const scope = (workspaceId: string) => queryString({ workspace_id: workspaceId })
const requestPath = (id: string) => `/review-requests/${encodeURIComponent(id)}`

async function listScans(path: string, workspaceId: string, signal: AbortSignal) {
  const scans: ScanRun[] = []
  for (let offset = 0; offset <= 100_000; offset += PAGE_SIZE) {
    const page = await apiRequest<ScanRun[]>(`${path}?${scope(workspaceId)}&offset=${offset}&limit=${PAGE_SIZE}`, { signal })
    scans.push(...page)
    if (page.length < PAGE_SIZE) break
  }
  return scans
}

export function trustedVerdict(scan: ScanRun | undefined): Verdict | undefined {
  if (scan?.authority === 'trusted' && scan.is_current_trusted) return scan.verdict ?? (scan.status === 'scanning' ? 'scanning' : undefined)
}

export function useRepositoryVerdict(request: ReviewRequest) {
  const { workspaceId, repositoryId, number, headSha } = request
  const { data } = useQuery({
    queryKey: ['repository-verdicts', workspaceId, repositoryId],
    queryFn: async ({ signal }) => {
      const scans = await listScans(`/repositories/${encodeURIComponent(repositoryId)}/scans`, workspaceId, signal)
      const verdicts = new Map<string, Verdict>()
      for (const scan of scans) {
        const verdict = trustedVerdict(scan)
        const key = `${scan.pr_number}:${scan.head_sha}`
        if (verdict && !verdicts.has(key)) verdicts.set(key, verdict)
      }
      return verdicts
    },
    enabled: production && Boolean(workspaceId),
    staleTime: 30_000,
    retry: false,
  })
  return production ? data?.get(`${number}:${headSha}`) : trustedVerdict(mockScans(request).find((scan) => scan.is_current_trusted))
}

export function usePullRequestScans(request: ReviewRequest | undefined, workspaceId: string | null | undefined) {
  return useQuery({
    queryKey: ['pull-request-scans', workspaceId, request?.id],
    queryFn: ({ signal }) => production
      ? listScans(`${requestPath(request!.id)}/scans`, workspaceId!, signal)
      : Promise.resolve(mockScans(request!)),
    enabled: Boolean(request && workspaceId),
    refetchInterval: production ? 30_000 : false,
    retry: false,
  })
}

export function useWorkflowChecks(request: ReviewRequest, enabled: boolean) {
  return useQuery({
    queryKey: ['workflow-checks', request.workspaceId, request.id, request.headSha],
    queryFn: ({ signal }) => production
      ? apiRequest<Checks>(`${requestPath(request.id)}/checks?${scope(request.workspaceId)}`, { signal })
      : Promise.resolve(mockChecks(request)),
    enabled,
    retry: false,
    refetchInterval: ({ state }) => {
      if (!production) return false
      const delay = state.data?.runs.some((run) => run.status !== 'completed' || run.jobs.some((job) => job.status !== 'completed')) ? 5_000 : 30_000
      const retryAfter = state.error instanceof ApiError ? state.error.retryAfterSeconds : undefined
      return Math.max(delay, (retryAfter ?? 0) * 1000)
    },
  })
}

export function useScanFindings(workspaceId: string, scanId: string | undefined) {
  return useQuery({
    queryKey: ['scan-findings', workspaceId, scanId],
    queryFn: ({ signal }) => production
      ? apiRequest<ScanFinding[]>(`/scans/${encodeURIComponent(scanId!)}/findings?${scope(workspaceId)}`, { signal })
      : Promise.resolve(mockFindings),
    enabled: Boolean(scanId),
    retry: false,
  })
}

export function useScanReviews(request: ReviewRequest, enabled: boolean) {
  const { workspaceId, repositoryId, number } = request
  return useQuery({
    queryKey: ['scan-reviews', workspaceId, repositoryId, number],
    queryFn: ({ signal }) => production
      ? apiRequest<Reviews>(`/workspaces/${encodeURIComponent(workspaceId)}/scan-reviews?${queryString({ repository_id: repositoryId, pr_number: String(number) })}`, { signal })
      : Promise.resolve([]),
    enabled,
    refetchInterval: production ? 30_000 : false,
    retry: false,
  })
}

export function useScanReviewPeople(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: workspaceQueryKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
    enabled,
    retry: false,
  })
}

export function readJobLog(request: ReviewRequest, jobId: number, signal: AbortSignal) {
  return production
    ? apiRequest<string>(`${requestPath(request.id)}/checks/jobs/${jobId}/log?${scope(request.workspaceId)}`, {
      signal, responseType: 'text', headers: { Accept: 'text/plain' },
    })
    : Promise.resolve('<build> complete')
}

export function githubUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.origin === 'https://github.com' && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

export function visibleText(value: string) {
  return value.replace(/[\p{Default_Ignorable_Code_Point}\p{Control}]/gu, (character) =>
    character === '\n' || character === '\t' ? character : `⟨U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`)
}
