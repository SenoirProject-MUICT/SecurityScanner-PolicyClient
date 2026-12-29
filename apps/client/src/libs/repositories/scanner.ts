import { useCallback, useState } from 'react'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, apiRequest, queryString } from '@/libs/api/client'
import type { components, paths } from '@/libs/api/scanner.generated'
import { listWorkspaceMembers } from '@/libs/workspaces'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import type { ReviewRequest } from './types'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { mockChecks, mockFindings, mockScanAgain, mockScans } from './mock-scanner'
import { scanIsStalled } from './scan-stalled'
import i18n from '../i18n/index.ts'

type GetJson<Path extends keyof paths> = paths[Path] extends {
  get: { responses: { 200: { content: { 'application/json': infer Data } } } }
} ? Data : never

export type ScanRun = components['schemas']['ScanRun'] & {
  // These fields are present on the pull request endpoint, including after a reload.
  blocked_before?: boolean
  requested_by_name?: string | null
}
export type CheckJob = components['schemas']['CheckJob']
export type CheckStep = components['schemas']['CheckStep']
export type ScanFinding = components['schemas']['ScanFinding']
export type Verdict = NonNullable<ScanRun['verdict']> | 'scanning'
const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:${key}`, { ...(opts ?? {}), lng: i18n.language })

/** Reads the label in the active language, so a record stays right after the language changes. */
export const verdictLabels: Record<Verdict, string> = new Proxy({} as Record<Verdict, string>, {
  get: (_target, property) => typeof property === 'string' ? tr(`pullRequests.verdict.${property}`) : undefined,
  ownKeys: () => ['allow', 'review', 'block', 'error', 'scanning', 'nothing_to_scan'],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})
type Checks = GetJson<'/api/v1/review-requests/{request_id}/checks'>
type Reviews = GetJson<'/api/v1/workspaces/{workspace_id}/scan-reviews'>

const production = useRuntimeModeStore.getState().isProd
const PAGE_SIZE = 100
/** Mock data behind the same delay and outage switches as the other mock services. */
async function mockRead<T>(name: string, read: () => T) {
  await simulateMockLoading(name)
  failMockRequest(name)
  return read()
}
const scope = (workspaceId: string) => queryString({ workspace_id: workspaceId })
const requestPath = (id: string) => `/review-requests/${encodeURIComponent(id)}`

type ScanAgainPost = paths['/api/v1/review-requests/{request_id}/scan-again']['post']
export type ScanAgainResult = ScanAgainPost['responses'][202]['content']['application/json']

export type ScanAgainFollow = Pick<ScanAgainResult, 'runId' | 'attempt' | 'url'> & {
  at: number
  startedBy?: string
  message?: string
}

export function scanRunUrl(request: ReviewRequest, runId: number) {
  return `https://github.com/${request.repositoryFullName}/actions/runs/${runId}`
}

export function scanAgain(request: ReviewRequest, scan: ScanRun) {
  if (!production) return mockRead('scan-again', () => mockScanAgain(request, scan))
  const data: ScanAgainPost['requestBody']['content']['application/json'] = { headSha: scan.head_sha }
  return apiRequest<ScanAgainResult>(`${requestPath(request.id)}/scan-again?${scope(request.workspaceId)}`, {
    method: 'POST',
    data,
    retryUnauthorized: false,
  })
}

export const SCAN_AGAIN_FORBIDDEN = 'Only a security admin or the owner can scan again.'
export const SCAN_AGAIN_NO_ANSWER = 'GitHub didn’t answer. The scan may have started, so check again in a minute.'
export const SCAN_AGAIN_TOO_OLD = 'Can’t scan again. Older than 30 days. Push a commit.'
export const SCAN_AGAIN_RUN_LIMIT = 'Can’t scan again. GitHub’s limit of 50 runs is reached. Push a commit.'
export const SCAN_AGAIN_BASE_CHANGED = 'Can’t scan again. The target branch changed. Push a commit.'

const SCAN_AGAIN_TEXT_KEYS: Record<string, string> = {
  [SCAN_AGAIN_FORBIDDEN]: 'pullRequests.scanAgain.forbidden',
  [SCAN_AGAIN_NO_ANSWER]: 'pullRequests.scanAgain.noAnswer',
  [SCAN_AGAIN_TOO_OLD]: 'pullRequests.scanAgain.tooOld',
  [SCAN_AGAIN_RUN_LIMIT]: 'pullRequests.scanAgain.runLimit',
  [SCAN_AGAIN_BASE_CHANGED]: 'pullRequests.scanAgain.baseChanged',
}

/** The localized words for the scan-again messages; unknown text is returned as it is. */
export function scanAgainText(text: string) {
  const key = SCAN_AGAIN_TEXT_KEYS[text]
  return key ? tr(key) : text
}

export type ScanAgainMessage = {
  text: string
  url?: string
  linkText?: string
  stop?: boolean
  inline?: string
  follow?: boolean
}

type ScanAgainCooldown = ScanAgainMessage & {
  retryAt: number
  scope: 'workspace' | 'installation' | 'user' | 'request'
}

export function scanAgainFailure(error: unknown, request: ReviewRequest, scan: ScanRun, advisoryText: (code: string) => string): ScanAgainMessage | ScanAgainCooldown {
  if (!(error instanceof ApiError) || error.status === 0 || (error.status >= 500 && error.code !== 'github_unavailable')) {
    return { text: scanAgainText(SCAN_AGAIN_NO_ANSWER), stop: true, follow: true }
  }
  if (error.status === 401) return { text: tr('pullRequests.scanAgain.sessionExpired') }
  if (error.status === 403) return { text: scanAgainText(SCAN_AGAIN_FORBIDDEN), stop: true, inline: scanAgainText(SCAN_AGAIN_FORBIDDEN) }
  if (error.status === 404) return { text: tr('pullRequests.scanAgain.notFound'), stop: true, inline: '' }

  const seconds = error.retryAfterSeconds
  const retryAt = seconds ? Date.now() + seconds * 1_000 : undefined
  const minutes = seconds ? Math.ceil(seconds / 60) : undefined
  const wait = minutes ? tr(minutes === 1 ? 'pullRequests.scanAgain.waitMinutesOne' : 'pullRequests.scanAgain.waitMinutesOther', { count: minutes }) : tr('pullRequests.scanAgain.waitMinute')

  switch (error.code) {
    case 'already_started':
      return { text: visibleText(error.message), stop: true, follow: true }
    case 'already_running':
      return { text: tr('pullRequests.scanAgain.alreadyRunning'), stop: true, follow: true }
    case 'workflow_off': {
      const workflow = scan.workflow_path.split('/').at(-1)
      const repo = `https://github.com/${request.repositoryFullName}`
      return {
        text: tr('pullRequests.scanAgain.workflowOff'),
        url: workflow ? `${repo}/actions/workflows/${encodeURIComponent(workflow)}` : `${repo}/actions`,
        linkText: tr('pullRequests.scanAgain.openWorkflow'),
      }
    }
    case 'permission_missing':
      return { text: visibleText(error.message), url: error.url, linkText: tr('pullRequests.scanAgain.openGithubSettings') }
    case 'too_many_scans':
      return { text: tr('pullRequests.scanAgain.tooManyScans', { wait }), scope: 'workspace', retryAt: retryAt ?? Date.now() + 60_000 }
    case 'github_busy':
      return { text: tr('pullRequests.scanAgain.githubBusy', { wait }), scope: 'installation', retryAt: retryAt ?? Date.now() + 60_000 }
    case 'github_unavailable':
      return { text: tr('pullRequests.scanAgain.githubUnavailable'), scope: 'request', retryAt: Date.now() + 60_000 }
    case 'try_again':
      return retryAt
        ? { text: tr('pullRequests.scanAgain.stillGoing'), scope: 'user', retryAt }
        : { text: tr('pullRequests.scanAgain.stillGoing') }
    case 'github_refused':
      return { text: tr('pullRequests.scanAgain.githubRefused'), url: scanRunUrl(request, scan.provider_run_id), linkText: tr('pullRequests.scanAgain.viewOnGithub') }
    case 'run_too_old':
      return { text: scanAgainText(SCAN_AGAIN_TOO_OLD), stop: true, inline: scanAgainText(SCAN_AGAIN_TOO_OLD) }
    case 'run_limit':
      return { text: scanAgainText(SCAN_AGAIN_RUN_LIMIT), stop: true, inline: scanAgainText(SCAN_AGAIN_RUN_LIMIT) }
    case 'base_changed':
      return { text: scanAgainText(SCAN_AGAIN_BASE_CHANGED), stop: true, inline: scanAgainText(SCAN_AGAIN_BASE_CHANGED) }
    case 'run_missing': {
      const text = tr('pullRequests.scanAgain.runMissing')
      return { text, stop: true, inline: text }
    }
    case 'fork':
    case 'workflow_changed':
    case 'workflow_only_on_branch':
      return { text: advisoryText(error.code), stop: true, inline: advisoryText(error.code) }
    case 'pr_closed':
    case 'repository_disconnected':
    case 'no_scan':
    case 'head_changed':
      return { text: visibleText(error.message), stop: true, inline: '' }
    default:
      return { text: scanAgainText(SCAN_AGAIN_NO_ANSWER), stop: true, follow: true }
  }
}

const scanAgainCooldownKey = ['scan-again-cooldowns']
type ScanAgainCooldowns = ReadonlyMap<string, ScanAgainCooldown>

export function useScanAgainCooldown(request: ReviewRequest, connectionId: string | undefined) {
  const client = useQueryClient()
  // The query cache is cleared when the authenticated user changes.
  const keys: Record<ScanAgainCooldown['scope'], string> = {
    workspace: `workspace:${request.workspaceId}`,
    installation: `installation:${connectionId ?? request.repositoryId}`,
    user: 'current-user',
    request: `request:${request.id}`,
  }
  const { data } = useQuery<ScanAgainCooldowns>({
    queryKey: scanAgainCooldownKey, queryFn: skipToken, gcTime: Infinity,
  })

  function latest(cooldowns: ScanAgainCooldowns | undefined) {
    let result: ScanAgainCooldown | undefined
    for (const key of Object.values(keys)) {
      const cooldown = cooldowns?.get(key)
      if (cooldown && (!result || cooldown.retryAt > result.retryAt)) result = cooldown
    }
    return result
  }

  return {
    cooldown: latest(data),
    isWaiting: () => (latest(client.getQueryData<ScanAgainCooldowns>(scanAgainCooldownKey))?.retryAt ?? 0) > Date.now(),
    record: (message: ScanAgainCooldown) => {
      client.setQueryData<ScanAgainCooldowns>(scanAgainCooldownKey, (previous) => {
        const now = Date.now()
        const next = new Map([...(previous ?? [])].filter(([, value]) => value.retryAt > now))
        const key = keys[message.scope]
        if ((next.get(key)?.retryAt ?? 0) < message.retryAt) next.set(key, message)
        return next
      })
    },
  }
}

export function useScanAgainFollow(request: ReviewRequest | undefined, headSha = request?.headSha) {
  const client = useQueryClient()
  const workspaceId = request?.workspaceId
  const requestId = request?.id
  const { data } = useQuery<ScanAgainFollow | null>({
    queryKey: ['scan-again-follow', workspaceId, requestId, headSha],
    queryFn: skipToken,
    initialData: null,
  })
  const follow = useCallback((next: ScanAgainFollow | null, targetHeadSha = headSha) => {
    client.setQueryData(['scan-again-follow', workspaceId, requestId, targetHeadSha], next)
  }, [client, workspaceId, requestId, headSha])
  return { data, follow }
}

export function scanAfter(runs: ScanRun[], headSha: string | undefined, follow: ScanAgainFollow) {
  return runs.find((run) => run.head_sha === headSha && (
    run.provider_run_id > follow.runId
    || (run.provider_run_id === follow.runId && run.run_attempt >= follow.attempt)
  ))
}

function readScanPage(path: string, workspaceId: string, signal: AbortSignal, offset = 0) {
  return apiRequest<ScanRun[]>(`${path}?${scope(workspaceId)}&offset=${offset}&limit=${PAGE_SIZE}`, { signal })
}

async function listScans(path: string, workspaceId: string, signal: AbortSignal, stopAt?: (scan: ScanRun) => boolean) {
  const scans: ScanRun[] = []
  for (let offset = 0; offset <= 100_000; offset += PAGE_SIZE) {
    const page = await readScanPage(path, workspaceId, signal, offset)
    scans.push(...page)
    if (page.length < PAGE_SIZE || (stopAt && page.some(stopAt))) break
  }
  return scans
}

export function trustedVerdict(scan: ScanRun | undefined): Verdict | undefined {
  if (scan?.authority === 'trusted' && scan.is_current_trusted) return scan.verdict ?? (scan.status === 'scanning' && !scanIsStalled(scan) ? 'scanning' : undefined)
}

export function useRepositoryVerdict(request: ReviewRequest) {
  const { workspaceId, repositoryId, number, headSha } = request
  const { data } = useQuery({
    queryKey: ['repository-verdicts', workspaceId, repositoryId],
    queryFn: async ({ signal }) => {
      const scans = await readScanPage(`/repositories/${encodeURIComponent(repositoryId)}/scans`, workspaceId, signal)
      const verdicts = new Map<string, Verdict>()
      for (const scan of scans) {
        const verdict = trustedVerdict(scan)
        const key = `${scan.pr_number}:${scan.head_sha}`
        if (verdict && !verdicts.has(key)) verdicts.set(key, verdict)
      }
      return { verdicts, hasOlderScans: scans.length === PAGE_SIZE }
    },
    enabled: production && Boolean(workspaceId),
    staleTime: 30_000,
    retry: false,
  })
  const recentVerdict = data?.verdicts.get(`${number}:${headSha}`)
  // On large repositories, a missing result may be older than the shared page.
  // Only walk history for this PR, and stop when its current trusted scan is found.
  const older = useQuery({
    queryKey: ['older-pull-request-verdict', workspaceId, request.id, headSha],
    queryFn: async ({ signal }) => {
      const matches = (scan: ScanRun) => scan.head_sha === headSha && Boolean(trustedVerdict(scan))
      const scans = await listScans(`${requestPath(request.id)}/scans`, workspaceId, signal, matches)
      return trustedVerdict(scans.find(matches)) ?? null
    },
    enabled: production && Boolean(data?.hasOlderScans) && !recentVerdict,
    staleTime: 30_000,
    retry: false,
  })
  if (!production) return trustedVerdict(mockScans(request).find((scan) => scan.is_current_trusted))
  return recentVerdict ?? (data?.hasOlderScans ? older.data ?? undefined : undefined)
}

/**
 * Opening a pull request starts the import of its scans in the background, and nothing says when it
 * has finished. An empty answer may only mean "not imported yet", so each visit to a head commit
 * reads the list several times, quickly, before "there is no scan" can be said.
 */
const SCAN_IMPORT_POLL_MS = 3_000
const SCAN_IMPORT_POLLS = 8
const SCAN_POLL_MS = 30_000

export function usePullRequestScans(request: ReviewRequest | undefined, workspaceId: string | null | undefined, headSha = request?.headSha) {
  const queryClient = useQueryClient()
  const queryKey = ['pull-request-scans', workspaceId, request?.id]
  const following = useScanAgainFollow(request, headSha).data
  const counts = () => {
    const state = queryClient.getQueryState(queryKey)
    return { answered: state?.dataUpdateCount ?? 0, failed: state?.errorUpdateCount ?? 0 }
  }
  // The cache outlives a visit, so reads are counted from where it stood when this one began.
  const visit = `${workspaceId}:${request?.id}:${headSha}`
  const [start, setStart] = useState(() => ({ visit, ...counts() }))
  if (start.visit !== visit) setStart({ visit, ...counts() })
  // One measure for the pace and the message: every read of this visit, answered or failed.
  const quickReadsDone = ({ answered, failed }: { answered: number; failed: number }) => answered - start.answered + failed - start.failed >= SCAN_IMPORT_POLLS

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => production
      ? listScans(`${requestPath(request!.id)}/scans`, workspaceId!, signal)
      : mockRead('pull-request-scans', () => mockScans(request!)),
    enabled: Boolean(request && workspaceId),
    // Failed reads count here too, so an outage does not keep the quick pace up.
    refetchInterval: ({ state }) => {
      if (following && Date.now() - following.at < 120_000
        && scanAfter(state.data ?? [], headSha, following)?.status !== 'completed') return SCAN_IMPORT_POLL_MS
      return !state.data?.some((scan) => scan.head_sha === headSha)
        && !quickReadsDone({ answered: state.dataUpdateCount, failed: state.errorUpdateCount })
        ? SCAN_IMPORT_POLL_MS : SCAN_POLL_MS
    },
    retry: false,
  })
  const now = counts()
  /** How far this visit has got in ruling out an import still on its way. */
  const importCheck: 'first' | 'running' | 'done' = quickReadsDone(now) ? 'done' : now.answered - start.answered < 2 ? 'first' : 'running'
  return { ...query, importCheck }
}

export function useWorkflowChecks(request: ReviewRequest, enabled: boolean) {
  return useQuery({
    queryKey: ['workflow-checks', request.workspaceId, request.id, request.headSha],
    queryFn: ({ signal }) => production
      ? apiRequest<Checks>(`${requestPath(request.id)}/checks?${scope(request.workspaceId)}`, { signal })
      : mockRead('workflow-checks', () => mockChecks(request)),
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
