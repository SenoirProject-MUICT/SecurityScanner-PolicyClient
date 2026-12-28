import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { countMockUnapprovedPolicies, returnMockPoliciesToDraft } from '@/libs/policies/mock'
import { getMockWorkspaceAccess, getMockWorkspaceBanner, setMockPolicyReview } from '@/libs/workspaces/mock'
import type { WorkspaceSettingsRepository } from './types'

export const mockWorkspaceSettingsRepository: WorkspaceSettingsRepository = {
  async get(workspaceId) {
    await simulateMockLoading()
    failMockRequest('workspace-settings')
    const access = getMockWorkspaceAccess(workspaceId)
    return { policyReviewEnabled: access.policyReviewEnabled, canManage: access.role === 'owner', ...countMockUnapprovedPolicies(workspaceId), ...getMockWorkspaceBanner(workspaceId) }
  },
  async setPolicyReview(workspaceId, enabled) {
    await simulateMockLoading()
    const access = getMockWorkspaceAccess(workspaceId)
    if (access.role !== 'owner' || !access.user) throw new Error('Only the workspace owner can change policy review.')
    if (access.policyReviewEnabled === enabled) return { policyReviewEnabled: enabled, returnedToDraftCount: 0 }
    setMockPolicyReview(workspaceId, enabled)
    const returnedToDraftCount = enabled ? 0 : returnMockPoliciesToDraft(workspaceId, access.user, 'Policy review was turned off.')
    return { policyReviewEnabled: enabled, returnedToDraftCount }
  },
}
