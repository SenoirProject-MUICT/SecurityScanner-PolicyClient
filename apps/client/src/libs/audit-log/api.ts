import { apiRequest, ApiRoute } from '@/libs/api/client'
import type { AuditCount, AuditEntry, AuditPage, AuditPerson, AuditRepository } from './types'

export const AUDIT_PAGE_SIZE = 50

const path = ApiRoute.workspaces.auditLog

export const apiAuditRepository: AuditRepository = {
  list(workspaceId, query, cursor) {
    return apiRequest<AuditPage>(path(workspaceId), { params: { ...query, ...(cursor && { cursor }), limit: AUDIT_PAGE_SIZE } })
  },
  count(workspaceId, query) {
    return apiRequest<AuditCount>(`${path(workspaceId)}/count`, { params: query })
  },
  entry(workspaceId, entryId) {
    return apiRequest<AuditEntry>(`${path(workspaceId)}/${encodeURIComponent(entryId)}`)
  },
  async people(workspaceId) {
    return (await apiRequest<{ items: AuditPerson[] }>(`${path(workspaceId)}/people`)).items
  },
  download(workspaceId, query) {
    return apiRequest<Blob>(`${path(workspaceId)}/download`, { params: query, responseType: 'blob', headers: { Accept: 'text/csv' } })
  },
}
