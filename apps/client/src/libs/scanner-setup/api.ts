import { apiRequest, HttpMethod, queryString } from '@/libs/api/client'
import type { ScannerSetupService } from './types'

const base = (repositoryId: string) => `/repositories/${encodeURIComponent(repositoryId)}/scanner/setup`
const scoped = (path: string, workspaceId: string) => `${path}?${queryString({ workspace_id: workspaceId })}`

export const apiScannerSetup: ScannerSetupService = {
  listVersions: () => apiRequest('/scanner/versions'),
  getCurrent: (workspaceId, repository) => apiRequest(scoped(base(repository.id), workspaceId)),
  getSuggestions: (workspaceId, repository) => apiRequest(scoped(`${base(repository.id)}/suggestions`, workspaceId)),
  preview: (workspaceId, repository, choices) => apiRequest(scoped(`${base(repository.id)}/preview`, workspaceId), { method: HttpMethod.Post, data: choices }),
  open: (workspaceId, repository, choices) => apiRequest(scoped(`${base(repository.id)}/pull-request`, workspaceId), { method: HttpMethod.Post, data: choices }),
}
