import { ApiError } from '@/libs/api/client'
import type { RepositoryConnection, ReviewRequestDetail } from '@/libs/repositories/types'
import type { ScanReview } from '@/libs/scan-reviews/types'
import { normalizeServerQuery, shouldQueryServer } from './query'
import type { PullRequestSearchResult, SecurityReviewSearchResult, ServerSearchResults } from './types'

const MAX_RESULTS_PER_GROUP = 5
const PR_NUMBER_RE = /^#?([0-9]+)$/
const MAX_PR_NUMBER = 2_147_483_647

type MockRepoRecord = { connection: RepositoryConnection; requests: ReviewRequestDetail[] }
type MockReviewStore = { reviews?: Record<string, ScanReview[]> }

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      window.clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function canCallerSeeReviews(workspaceId: string): boolean {
  try {
    const authRaw = window.localStorage.getItem('policy-desk.mock-auth.v1')
    const wsRaw = window.localStorage.getItem('policy-desk.mock-workspaces.v1')
    if (!authRaw || !wsRaw) return false
    const user = JSON.parse(authRaw) as { id?: string }
    const wsData = JSON.parse(wsRaw) as { members?: Array<{ workspaceId: string; userId: string | null; status: string; role: string }> }
    const member = wsData.members?.find((m) => m.workspaceId === workspaceId && m.userId === user.id && m.status === 'active')
    return member?.role === 'owner' || member?.role === 'security_admin'
  } catch {
    return false
  }
}

function parseQuery(raw: string): { prNumber: number | null; text: string | null } {
  const cleaned = normalizeServerQuery(raw)
  if (!shouldQueryServer(cleaned)) return { prNumber: null, text: null }
  const match = PR_NUMBER_RE.exec(cleaned)
  if (match) {
    const digits = match[1]!
    const num = Number(digits)
    const validNum = Number.isInteger(num) && num >= 1 && num <= MAX_PR_NUMBER ? num : null
    if (validNum === null && cleaned.startsWith('#')) return { prNumber: null, text: null }
    if (validNum === null) return { prNumber: null, text: cleaned.length >= 2 ? cleaned : null }
    if (digits.length === 1) return { prNumber: validNum, text: null }
    return { prNumber: validNum, text: cleaned }
  }
  return { prNumber: null, text: cleaned }
}

function rankMatch(prNumber: number | null, title: string | null, query: { prNumber: number | null; text: string | null }): number {
  if (query.prNumber !== null && prNumber === query.prNumber) return 0
  if (query.text && title) {
    const t = title.toLowerCase()
    const q = query.text.toLowerCase()
    if (t === q) return 1
    if (t.startsWith(q)) return 2
    if (t.includes(q)) return 3
  }
  return -1
}

export async function mockSearchWorkspace(
  workspaceId: string,
  rawQuery: string,
  signal?: AbortSignal,
): Promise<ServerSearchResults> {
  const delay = Number(window.sessionStorage.getItem('mock-delay:workspace-search') ?? 0)
  await waitWithSignal(Number.isFinite(delay) && delay > 0 ? delay : 0, signal)
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  const failMode = window.sessionStorage.getItem('mock-fail:workspace-search')
  if (failMode === '429') throw new ApiError('Too many search requests.', 429, { retryAfterSeconds: 5 })
  if (failMode) throw new ApiError('The server did not answer.', 503)

  const parsed = parseQuery(rawQuery)
  if (parsed.prNumber === null && parsed.text === null) {
    return { pull_requests: [], reviews: [] }
  }

  let repoRecord: MockRepoRecord | undefined
  try {
    const store = JSON.parse(window.localStorage.getItem('policy-desk.repositories.v2') ?? '{}') as Record<string, MockRepoRecord>
    repoRecord = store[workspaceId]
  } catch {
    repoRecord = undefined
  }

  const allRequests = repoRecord?.requests ?? []
  const repoMap = new Map<string, RepositoryConnection['repositories'][number]>()
  for (const repo of repoRecord?.connection.repositories ?? []) repoMap.set(repo.id, repo)

  const pullRequests: Array<{ rank: number; item: PullRequestSearchResult }> = []
  for (const req of allRequests) {
    const rank = rankMatch(req.number, req.title, parsed)
    if (rank < 0) continue
    pullRequests.push({
      rank,
      item: {
        id: req.id,
        repository_id: req.repositoryId,
        repository_full_name: req.repositoryFullName,
        number: req.number,
        title: req.title,
        state: req.state,
        is_draft: req.isDraft,
        updated_at: req.updatedAt,
      },
    })
  }
  pullRequests.sort((a, b) => a.rank - b.rank || b.item.updated_at.localeCompare(a.item.updated_at) || a.item.id.localeCompare(b.item.id))

  const reviews: Array<{ rank: number; item: SecurityReviewSearchResult }> = []
  if (canCallerSeeReviews(workspaceId)) {
    let reviewRows: ScanReview[]
    try {
      const reviewStore = JSON.parse(window.localStorage.getItem('policy-desk.scan-reviews.v1') ?? '{}') as MockReviewStore
      reviewRows = reviewStore.reviews?.[workspaceId] ?? []
    } catch {
      reviewRows = []
    }
    const requestByKey = new Map<string, ReviewRequestDetail>()
    for (const req of allRequests) requestByKey.set(`${req.repositoryId}:${req.number}`, req)

    for (const rev of reviewRows) {
      const liveReq = rev.pr_number !== null ? requestByKey.get(`${rev.repository_id}:${rev.pr_number}`) : undefined
      const title = liveReq ? liveReq.title : (rev.pr_title ?? null)
      const rank = rankMatch(rev.pr_number, title, parsed)
      if (rank < 0) continue
      const repo = repoMap.get(rev.repository_id)
      const status: SecurityReviewSearchResult['status'] = rev.superseded_at ? 'superseded' : rev.decided_at ? 'completed' : 'open'
      reviews.push({
        rank,
        item: {
          id: rev.id,
          repository_id: rev.repository_id,
          repository_full_name: liveReq?.repositoryFullName ?? repo?.fullName ?? 'Repository',
          pr_number: rev.pr_number,
          title,
          status,
          decision: rev.decision,
          severity: rev.severity,
          suggested_severity: rev.suggested_severity,
          created_at: rev.created_at,
          repository_disconnected_at: rev.repository_disconnected_at ?? null,
        },
      })
    }
    reviews.sort((a, b) => a.rank - b.rank || b.item.created_at.localeCompare(a.item.created_at) || a.item.id.localeCompare(b.item.id))
  }

  return {
    pull_requests: pullRequests.slice(0, MAX_RESULTS_PER_GROUP).map((entry) => entry.item),
    reviews: reviews.slice(0, MAX_RESULTS_PER_GROUP).map((entry) => entry.item),
  }
}
