import { ApiError, apiRequest, apiResponse, ApiRoute, HttpMethod, queryString } from '@/libs/api/client'
import { filenameFromContentDisposition } from '@/libs/api/download'
import { validateBulkInput } from './bulk'
import {
  buildExportBody,
  formatPolicyExportFilename,
  parseExportCount,
  POLICY_EXPORT_INCOMPLETE_MESSAGE,
  verifyExportComplete,
} from './export'
import type { Policy, PolicyActivity, PolicyApprovalEvent, PolicyBulkRequest, PolicyBulkResult, PolicyExportFile, PolicyExportRequest, PolicyInput, PolicyReadConfirmationSettingResult, PolicyReadConfirmationsReport, PolicyReadConfirmResult, PolicyReadRemindResult, PolicyRepository, PolicyToggleStatus, PolicyVersion } from './types'

export const apiPolicyRepository: PolicyRepository = {
  list(workspaceId) {
    return apiRequest<Policy[]>(`${ApiRoute.policies.collection}?${queryString({ workspace_id: workspaceId })}`)
  },
  create(input) {
    return apiRequest<Policy>(`${ApiRoute.policies.collection}?${queryString({ workspace_id: input.workspaceId })}`, { method: HttpMethod.Post, data: { ...toPolicyPayload(input), pickedLabels: input.pickedLabels } })
  },
  update(id, input) {
    return apiRequest<Policy>(`${ApiRoute.policies.item(id)}?${queryString({ workspace_id: input.workspaceId })}`, { method: HttpMethod.Put, data: { ...toPolicyPayload(input), expectedVersion: input.expectedVersion, baseLabels: input.baseLabels } })
  },
  async delete(id, workspaceId) {
    await apiRequest<void>(`${ApiRoute.policies.item(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Delete })
  },
  setStatus(id, status: PolicyToggleStatus, workspaceId, localDate) {
    return apiRequest<Policy>(`${ApiRoute.policies.status(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Patch, data: { status, localDate } })
  },
  publish(id, workspaceId, localDate) {
    return apiRequest<Policy>(`${ApiRoute.policies.publish(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: { localDate } })
  },
  submit(id, workspaceId, note, expectedVersion) {
    return apiRequest<Policy>(`${ApiRoute.policies.submit(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: expectedVersion === undefined ? { note } : { note, expectedVersion } })
  },
  approve(id, workspaceId, note, expectedVersion, localDate) {
    return apiRequest<Policy>(`${ApiRoute.policies.approve(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: { note, expectedVersion, localDate } })
  },
  reject(id, workspaceId, note, expectedVersion) {
    return apiRequest<Policy>(`${ApiRoute.policies.reject(id)}?${queryString({ workspace_id: workspaceId })}`, { method: HttpMethod.Post, data: { note, expectedVersion } })
  },
  listHistory(id, workspaceId) {
    return apiRequest<PolicyApprovalEvent[]>(`${ApiRoute.policies.history(id)}?${queryString({ workspace_id: workspaceId })}`)
  },
  listActivity(workspaceId) {
    return apiRequest<PolicyActivity[]>(`${ApiRoute.policies.activity}?${queryString({ workspace_id: workspaceId })}`)
  },
  listVersions(id, workspaceId) {
    return apiRequest<PolicyVersion[]>(`${ApiRoute.policies.versions(id)}?${queryString({ workspace_id: workspaceId })}`)
  },
  getVersion(id, version, workspaceId) {
    return apiRequest<PolicyVersion>(`${ApiRoute.policies.version(id, version)}?${queryString({ workspace_id: workspaceId })}`)
  },
  async export(workspaceId: string, input: PolicyExportRequest, signal?: AbortSignal): Promise<PolicyExportFile> {
    const { data: blob, headers } = await apiResponse<Blob>(
      `${ApiRoute.policies.export}?${queryString({ workspace_id: workspaceId })}`,
      {
        method: HttpMethod.Post,
        data: buildExportBody(input),
        responseType: 'blob',
        signal,
        headers: { Accept: 'text/markdown' },
      },
    )
    const count = parseExportCount(headers?.['x-policy-count'])
    const missing = parseExportCount(headers?.['x-policies-missing']) ?? 0
    const text = await blob.text()
    if (count === null || !verifyExportComplete(text, count)) {
      throw new ApiError(POLICY_EXPORT_INCOMPLETE_MESSAGE, 409, { reason: 'incomplete' })
    }
    const fallback = formatPolicyExportFilename('', input.localDate ?? new Date().toISOString().slice(0, 10))
    const filename = filenameFromContentDisposition(
      typeof headers?.['content-disposition'] === 'string' ? headers['content-disposition'] : null,
      fallback,
    )
    return { blob, filename, count, missing }
  },
  confirmRead(id, workspaceId, expectedVersion) {
    return apiRequest<PolicyReadConfirmResult>(
      `${ApiRoute.policies.confirmRead(id)}?${queryString({ workspace_id: workspaceId })}`,
      { method: HttpMethod.Post, data: { expectedVersion } },
    )
  },
  setReadConfirmation(id, workspaceId, required) {
    return apiRequest<PolicyReadConfirmationSettingResult>(
      `${ApiRoute.policies.readConfirmation(id)}?${queryString({ workspace_id: workspaceId })}`,
      { method: HttpMethod.Patch, data: { required } },
    )
  },
  listReadConfirmations(id, workspaceId) {
    return apiRequest<PolicyReadConfirmationsReport>(
      `${ApiRoute.policies.readConfirmations(id)}?${queryString({ workspace_id: workspaceId })}`,
    )
  },
  remindReadConfirmations(id, workspaceId) {
    return apiRequest<PolicyReadRemindResult>(
      `${ApiRoute.policies.remindReadConfirmations(id)}?${queryString({ workspace_id: workspaceId })}`,
      { method: HttpMethod.Post },
    )
  },
  bulkChange(workspaceId: string, input: PolicyBulkRequest): Promise<PolicyBulkResult[]> {
    validateBulkInput(input)
    return apiRequest<PolicyBulkResult[]>(
      `${ApiRoute.policies.bulk}?${queryString({ workspace_id: workspaceId })}`,
      {
        method: HttpMethod.Post,
        data: {
          action: input.action,
          items: input.items.map((item) =>
            item.updatedAt !== undefined ? { id: item.id, updatedAt: item.updatedAt } : { id: item.id },
          ),
          ...(input.localDate !== undefined ? { localDate: input.localDate } : {}),
        },
      },
    )
  },
}

function toPolicyPayload(input: PolicyInput) {
  return {
    name: input.name,
    description: input.description,
    labels: input.labels,
    // Left out, the server keeps the current value (medium for a new policy).
    severity: input.severity,
    status: input.status,
    effectiveFrom: input.effectiveFrom,
    effectiveUntil: input.effectiveUntil,
    localDate: input.localDate,
  }
}
