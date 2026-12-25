import type { components } from '@/libs/api/scanner.generated'
import type { ScanFinding } from '@/libs/scan-reviews/types'

type Schemas = components['schemas']
export type DisconnectedRepository = Schemas['DisconnectedRepository']
export type HistoryScan = Schemas['RepositoryScan']
export type HistoryCounts = Schemas['RepositoryScanCounts']
export type KeptScan = Schemas['ScanDetail']
/** 'open' is a review nobody has decided (on hold while disconnected), 'completed' a decided one. */
export type OutcomeFilter = 'open' | 'completed'

export type HistoryRepository = {
  disconnectedRepositories(workspaceId: string): Promise<DisconnectedRepository[]>
  /** Newest first. */
  scans(workspaceId: string, repositoryId: string, page: { offset: number; limit: number; outcome: OutcomeFilter | null }): Promise<HistoryScan[]>
  counts(workspaceId: string, repositoryId: string): Promise<HistoryCounts>
  scan(workspaceId: string, scanId: string): Promise<KeptScan>
  findings(workspaceId: string, scanId: string): Promise<ScanFinding[]>
}
