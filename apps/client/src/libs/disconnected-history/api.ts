import { apiRequest, queryString } from '@/libs/api/client'
import type { ScanFinding } from '@/libs/scan-reviews/types'
import type { DisconnectedRepository, HistoryCounts, HistoryRepository, HistoryScan, KeptScan } from './types'

const repositoryPath = (repositoryId: string) => `/repositories/${encodeURIComponent(repositoryId)}/scans`
const scanPath = (scanId: string) => `/scans/${encodeURIComponent(scanId)}`

export const apiHistoryRepository: HistoryRepository = {
  disconnectedRepositories: (workspaceId) => apiRequest<DisconnectedRepository[]>(`/repositories/disconnected?${queryString({ workspace_id: workspaceId })}`),
  scans: (workspaceId, repositoryId, { offset, limit, outcome }) => apiRequest<HistoryScan[]>(`${repositoryPath(repositoryId)}?${queryString({ workspace_id: workspaceId, offset: String(offset), limit: String(limit), ...(outcome && { outcome }) })}`),
  counts: (workspaceId, repositoryId) => apiRequest<HistoryCounts>(`${repositoryPath(repositoryId)}/counts?${queryString({ workspace_id: workspaceId })}`),
  scan: (workspaceId, scanId) => apiRequest<KeptScan>(`${scanPath(scanId)}?${queryString({ workspace_id: workspaceId })}`),
  findings: (workspaceId, scanId) => apiRequest<ScanFinding[]>(`${scanPath(scanId)}/findings?${queryString({ workspace_id: workspaceId, limit: '100' })}`),
}
