import { apiRequest, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import type { DeletedWorkspacePage, DeletedWorkspaceService, RestoreWorkspaceInput, RestoredWorkspace } from './types'

export const apiDeletedWorkspaceService: DeletedWorkspaceService = {
  async listDeleted({ cursor = null, limit = 50 } = {}) {
    const params: Record<string, string> = { limit: String(limit) }
    if (cursor) params.cursor = cursor
    return apiRequest<DeletedWorkspacePage>(`${ApiRoute.workspaces.deleted}${queryString(params)}`)
  },
  async restore(workspaceId, input: RestoreWorkspaceInput = {}) {
    const data: Record<string, unknown> = {}
    if (input.revision !== undefined) data.revision = input.revision
    if (input.name !== undefined) data.name = input.name
    return apiRequest<RestoredWorkspace>(ApiRoute.workspaces.restore(workspaceId), { method: HttpMethod.Post, data })
  },
}
