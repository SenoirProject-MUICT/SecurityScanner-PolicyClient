import { apiRequest } from '@/libs/api/client'
import type { components, paths } from './openapi'

type Schema = components['schemas']
type WorkspacePath = '/api/v1/workspaces/{workspace_id}'
type ListQuery = NonNullable<paths[`${WorkspacePath}/training-samples`]['get']['parameters']['query']>

export type TrainingFilters = Omit<ListQuery, 'cursor' | 'limit'>
export type TrainingSummary = Schema['TrainingSummary']
export type TrainingSample = Schema['TrainingSampleListItem']
export type TrainingDetail = Schema['TrainingSampleDetail']
export type TrainingFile = Schema['TrainingFile']
export type TrainingFinding = Schema['TrainingFinding']
export type TrainingHistoryEntry = Schema['TrainingHistoryEntry']
export type DownloadFormat = Schema['TrainingDownloadEntry']['format']
export type RetentionDays = Schema['TrainingRetentionInput']['retention_days']

const workspacePath = (id: string) => `/workspaces/${encodeURIComponent(id)}`
const samplePath = (workspaceId: string, id: string) => `${workspacePath(workspaceId)}/training-samples/${encodeURIComponent(id)}`
export const trainingKey = (workspaceId: string, userId: string) => ['training', workspaceId, userId] as const

export const trainingApi = {
  list: (workspaceId: string, filters: TrainingFilters, cursor: string | null, signal: AbortSignal) =>
    apiRequest<Schema['TrainingSampleList']>(`${workspacePath(workspaceId)}/training-samples`, { params: { ...filters, cursor, limit: 50 }, signal }),
  summary: (workspaceId: string, filters: TrainingFilters, signal: AbortSignal) =>
    apiRequest<TrainingSummary>(`${workspacePath(workspaceId)}/training-samples/summary`, { params: filters, signal }),
  detail: (workspaceId: string, sampleId: string, signal: AbortSignal) =>
    apiRequest<TrainingDetail>(samplePath(workspaceId, sampleId), { signal }),
  file: (workspaceId: string, sampleId: string, fileId: string, signal: AbortSignal) =>
    apiRequest<TrainingFile>(`${samplePath(workspaceId, sampleId)}/files/${encodeURIComponent(fileId)}`, { signal }),
  exclude: (workspaceId: string, sampleId: string, excluded: boolean) =>
    apiRequest<Schema['TrainingSampleExclusion']>(`${samplePath(workspaceId, sampleId)}/exclusion`, {
      method: 'PUT', data: { excluded } satisfies Schema['TrainingExclusionInput'],
    }),
  retention: (workspaceId: string, signal: AbortSignal) =>
    apiRequest<Schema['TrainingSettings']>(`${workspacePath(workspaceId)}/training-settings`, { signal }),
  saveRetention: (workspaceId: string, days: RetentionDays) =>
    apiRequest<Schema['TrainingSettings']>(`${workspacePath(workspaceId)}/training-settings`, {
      method: 'PUT', data: { retention_days: days } satisfies Schema['TrainingRetentionInput'],
    }),
  risks: (workspaceId: string, signal: AbortSignal) =>
    apiRequest<Schema['RiskTypeCatalogue']>(`${workspacePath(workspaceId)}/scan-risk-types`, { signal }),
  downloads: (workspaceId: string, cursor: string | null, signal: AbortSignal) =>
    apiRequest<Schema['TrainingDownloadList']>(`${workspacePath(workspaceId)}/training-downloads`, { params: { cursor, limit: 50 }, signal }),
  download: (workspaceId: string, filters: TrainingFilters, format: DownloadFormat, signal: AbortSignal) =>
    apiRequest<Blob>(`${workspacePath(workspaceId)}/training-data/download`, {
      params: { ...filters, format }, responseType: 'blob', signal, headers: { Accept: 'application/x-ndjson, text/csv' },
    }),
  scans: (workspaceId: string, repositoryId: string, offset: number, signal: AbortSignal) =>
    apiRequest<Schema['ScanRun'][]>(`/repositories/${encodeURIComponent(repositoryId)}/scans`, {
      params: { workspace_id: workspaceId, offset, limit: 100 }, signal,
    }),
}
