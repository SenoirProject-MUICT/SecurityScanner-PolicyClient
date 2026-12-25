import { apiRequest, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import type { LabelChange, LabelRepository, PolicyChoiceResult, PolicyLabel } from './types'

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
  async delete(id, workspaceId, removeFromPolicies) {
    await apiRequest<void>(`${ApiRoute.labels.item(id)}?${queryString({ workspace_id: workspaceId, ...(removeFromPolicies && { remove_from_policies: 'true' }) })}`, { method: HttpMethod.Delete })
  },
  merge(id, targetId, workspaceId) {
    return apiRequest<LabelChange>(`${ApiRoute.labels.merge(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: { targetId } })
  },
  choosePolicies(id, choice, workspaceId) {
    return apiRequest<PolicyChoiceResult>(`${ApiRoute.labels.policies(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: choice })
  },
}
