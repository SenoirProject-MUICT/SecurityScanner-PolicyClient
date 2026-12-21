import { apiRequest, HttpMethod, queryString } from '@/libs/api/client'
import type { ScanFinding, ScanReview, ScanReviewEvent, ScanReviewRepository, ScanRun, RiskTypeCatalogue } from './types'

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`
const reviewPath = (workspaceId: string, reviewId: string) => `${base(workspaceId)}/scan-reviews/${encodeURIComponent(reviewId)}`

export const apiScanReviewRepository: ScanReviewRepository = {
  list(workspaceId, { status, offset = 0, limit = 100 }) {
    return apiRequest<ScanReview[]>(`${base(workspaceId)}/scan-reviews?${queryString({ status, offset: String(offset), limit: String(limit) })}`)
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
    const runs = await apiRequest<ScanRun[]>(`/repositories/${encodeURIComponent(repositoryId)}/scans?${queryString({ workspace_id: workspaceId, limit: '100' })}`)
    return runs.find((run) => run.id === scanRunId) ?? null
  },
  findings: (workspaceId, scanRunId) => apiRequest<ScanFinding[]>(`/scans/${encodeURIComponent(scanRunId)}/findings?${queryString({ workspace_id: workspaceId, limit: '100' })}`),
}
