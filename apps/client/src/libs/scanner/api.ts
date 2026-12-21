import { apiRequest, HttpMethod, queryString } from '@/libs/api/client'
import type { ScannerService } from './types'

const base = (repositoryId: string) => `/repositories/${encodeURIComponent(repositoryId)}/scanner`
const scoped = (path: string, workspaceId: string) => `${path}?${queryString({ workspace_id: workspaceId })}`

export const apiScanner: ScannerService = {
  getStatus: (workspaceId, repository) => apiRequest(scoped(base(repository.id), workspaceId)),
  getSettings: (workspaceId, repository) => apiRequest(scoped(`${base(repository.id)}/settings`, workspaceId)),
  updateSettings: (workspaceId, repository, patch) => apiRequest(scoped(`${base(repository.id)}/settings`, workspaceId), { method: HttpMethod.Patch, data: patch }),
  testConnection: (workspaceId, repository) => apiRequest(scoped(`${base(repository.id)}/test-connection`, workspaceId), { method: HttpMethod.Post }),
}
