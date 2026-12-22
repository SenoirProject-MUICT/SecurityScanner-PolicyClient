import { apiRequest, HttpMethod, queryString } from '@/libs/api/client'
import type { ScannerConnectionResult, ScannerService } from './types'

/** apiRequest returns only the body, so the Retry-After header of a cached result is folded into it. */
function withRetryAfter(body: unknown, headers: Record<string, unknown>): ScannerConnectionResult {
  const result = (typeof body === 'string' ? JSON.parse(body) : body) as ScannerConnectionResult
  const seconds = Number(headers['retry-after'])
  return Number.isFinite(seconds) && seconds > 0 ? { ...result, retry_after: seconds } : result
}

const base = (repositoryId: string) => `/repositories/${encodeURIComponent(repositoryId)}/scanner`
const scoped = (path: string, workspaceId: string) => `${path}?${queryString({ workspace_id: workspaceId })}`

export const apiScanner: ScannerService = {
  getStatus: (workspaceId, repository) => apiRequest(scoped(base(repository.id), workspaceId)),
  getSettings: (workspaceId, repository) => apiRequest(scoped(`${base(repository.id)}/settings`, workspaceId)),
  updateSettings: (workspaceId, repository, patch) => apiRequest(scoped(`${base(repository.id)}/settings`, workspaceId), { method: HttpMethod.Patch, data: patch }),
  testConnection: (workspaceId, repository) => apiRequest(scoped(`${base(repository.id)}/test-connection`, workspaceId), { method: HttpMethod.Post, transformResponse: [withRetryAfter] }),
}
