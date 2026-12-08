import { apiRequest, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import type { PolicyReviewUpdate, WorkspaceSettings, WorkspaceSettingsRepository } from './types'

export const apiWorkspaceSettingsRepository: WorkspaceSettingsRepository = {
  get(workspaceId) {
    return apiRequest<WorkspaceSettings>(`${ApiRoute.workspaceSettings}?${queryString({ workspace_id: workspaceId })}`)
  },
  setPolicyReview(workspaceId, enabled) {
    return apiRequest<PolicyReviewUpdate>(`${ApiRoute.workspaceSettings}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Put, data: { policyReviewEnabled: enabled } })
  },
}
