import { apiRequest, HttpMethod, queryString } from '@/libs/api/client'
import type { ScanFinding, ScanReview, ScanReviewEvent, ScanReviewRepository, ScanRun, RiskTypeCatalogue } from './types'

const PAGE = 100
const MAX_PAGES = 50
const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`
const reviewPath = (workspaceId: string, reviewId: string) => `${base(workspaceId)}/scan-reviews/${encodeURIComponent(reviewId)}`

export const apiScanReviewRepository: ScanReviewRepository = {
  // The queue, its filters and the reviewer counts all work over the whole list, so read every page.
  async list(workspaceId, { status }) {
    const all: ScanReview[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await apiRequest<ScanReview[]>(`${base(workspaceId)}/scan-reviews?${queryString({ status, offset: String(page * PAGE), limit: String(PAGE) })}`)
      all.push(...rows)
      if (rows.length < PAGE) break
    }
    return all
  },
  get: (workspaceId, reviewId) => apiRequest<ScanReview>(reviewPath(workspaceId, reviewId)),
  events: (workspaceId, reviewId) => apiRequest<ScanReviewEvent[]>(`${reviewPath(workspaceId, reviewId)}/events?limit=100`),
  take: (workspaceId, reviewId) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/take`, { method: HttpMethod.Post }),
  assign: (workspaceId, reviewId, userId) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/assignee`, { method: HttpMethod.Put, data: { user_id: userId } }),
  saveDecision: (workspaceId, reviewId, input) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/decision`, { method: HttpMethod.Put, data: input }),
  riskTypes: (workspaceId) => apiRequest<RiskTypeCatalogue>(`${base(workspaceId)}/scan-risk-types`),
  addRiskType: (workspaceId, input) => apiRequest<RiskTypeCatalogue>(`${base(workspaceId)}/scan-risk-types`, { method: HttpMethod.Post, data: input }),
  removeRiskType: (workspaceId, key) => apiRequest<RiskTypeCatalogue>(`${base(workspaceId)}/scan-risk-types/${encodeURIComponent(key)}`, { method: HttpMethod.Delete }),
  async scanRun(workspaceId, repositoryId, scanRunId) {
    // There is no lookup by id, so page the history until the referenced scan turns up.
    for (let page = 0; page < MAX_PAGES; page++) {
      const runs = await apiRequest<ScanRun[]>(`/repositories/${encodeURIComponent(repositoryId)}/scans?${queryString({ workspace_id: workspaceId, offset: String(page * PAGE), limit: String(PAGE) })}`)
      const found = runs.find((run) => run.id === scanRunId)
      if (found) return found
      if (runs.length < PAGE) break
    }
    return null
  },
  findings: (workspaceId, scanRunId) => apiRequest<ScanFinding[]>(`/scans/${encodeURIComponent(scanRunId)}/findings?${queryString({ workspace_id: workspaceId, limit: '100' })}`),
}
