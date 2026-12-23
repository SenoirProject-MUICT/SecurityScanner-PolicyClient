import { apiRequest, HttpMethod, queryString } from '@/libs/api/client'
import { findInPages, readAllPages } from './paging'
import type { ReviewApproval, ReviewFile, ReviewSettings, ScanFinding, ScanReview, ScanReviewEvent, ScanReviewRepository, ScanRun, RiskTypeCatalogue } from './types'

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`
const reviewPath = (workspaceId: string, reviewId: string) => `${base(workspaceId)}/scan-reviews/${encodeURIComponent(reviewId)}`

export const apiScanReviewRepository: ScanReviewRepository = {
  // The queue, its filters and the reviewer counts all work over the whole list, so read every page.
  list(workspaceId, { status }) {
    return readAllPages((offset, limit) => apiRequest<ScanReview[]>(`${base(workspaceId)}/scan-reviews?${queryString({ status, offset: String(offset), limit: String(limit) })}`)).then(({ items, complete }) => ({ reviews: items, complete }))
  },
  counts: (workspaceId) => apiRequest<{ completed: number }>(`${base(workspaceId)}/scan-reviews/counts`),
  get: (workspaceId, reviewId) => apiRequest<ScanReview>(reviewPath(workspaceId, reviewId)),
  events: (workspaceId, reviewId) => apiRequest<ScanReviewEvent[]>(`${reviewPath(workspaceId, reviewId)}/events?limit=100`),
  take: (workspaceId, reviewId) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/take`, { method: HttpMethod.Post }),
  assign: (workspaceId, reviewId, userId) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/assignee`, { method: HttpMethod.Put, data: { user_id: userId } }),
  saveDecision: (workspaceId, reviewId, input) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/decision`, { method: HttpMethod.Put, data: input }),
  sendToGithub: (workspaceId, reviewId) => apiRequest<ScanReview>(`${reviewPath(workspaceId, reviewId)}/github`, { method: HttpMethod.Post }),
  approval: (workspaceId, reviewId) => apiRequest<ReviewApproval>(`${reviewPath(workspaceId, reviewId)}/approval`),
  settings: (workspaceId) => apiRequest<ReviewSettings>(`${base(workspaceId)}/scan-review-settings`),
  saveSettings: (workspaceId, data) => apiRequest<ReviewSettings>(`${base(workspaceId)}/scan-review-settings`, { method: HttpMethod.Put, data }),
  riskTypes: (workspaceId) => apiRequest<RiskTypeCatalogue>(`${base(workspaceId)}/scan-risk-types`),
  addRiskType: (workspaceId, input) => apiRequest<RiskTypeCatalogue>(`${base(workspaceId)}/scan-risk-types`, { method: HttpMethod.Post, data: input }),
  removeRiskType: (workspaceId, key) => apiRequest<RiskTypeCatalogue>(`${base(workspaceId)}/scan-risk-types/${encodeURIComponent(key)}`, { method: HttpMethod.Delete }),
  async scanRun(workspaceId, repositoryId, scanRunId) {
    // There is no lookup by id, so page the history until the referenced scan turns up.
    return findInPages((offset, limit) => apiRequest<ScanRun[]>(`/repositories/${encodeURIComponent(repositoryId)}/scans?${queryString({ workspace_id: workspaceId, offset: String(offset), limit: String(limit) })}`), (run) => run.id === scanRunId).then(({ item, complete }) => ({ run: item, complete }))
  },
  file: (workspaceId, reviewId, path) => apiRequest<ReviewFile>(`${reviewPath(workspaceId, reviewId)}/file?${queryString({ path })}`),
  findings: (workspaceId, scanRunId) => apiRequest<ScanFinding[]>(`/scans/${encodeURIComponent(scanRunId)}/findings?${queryString({ workspace_id: workspaceId, limit: '100' })}`),
}
