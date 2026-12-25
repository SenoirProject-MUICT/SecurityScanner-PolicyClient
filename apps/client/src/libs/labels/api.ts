import { apiRequest, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import type { LabelRepository, PolicyLabel } from './types'

export const apiLabelRepository: LabelRepository = {
  list(workspaceId) {
    return apiRequest<PolicyLabel[]>(`${ApiRoute.labels.collection}?${queryString({ workspace_id: workspaceId })}`)
  },
  create(input, _ownerId, _createdBy, workspaceId) {
    return apiRequest<PolicyLabel>(`${ApiRoute.labels.collection}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: input })
  },
  update(id, input, workspaceId) {
    return apiRequest<PolicyLabel>(`${ApiRoute.labels.item(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Patch, data: input })
  },
  async delete(id, workspaceId) {
    await apiRequest<void>(`${ApiRoute.labels.item(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Delete })
  },
}
