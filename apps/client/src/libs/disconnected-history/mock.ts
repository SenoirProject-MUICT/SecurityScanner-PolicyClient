import { simulateMockLoading } from '@/libs/mock-delay'
import { ApiError } from '@/libs/api/client'
import { mockRepositoryIntegration } from '@/libs/repositories/mock'
import { listWorkspaceMembers } from '@/libs/workspaces'
import { canReviewScans } from '@/libs/workspaces/permissions'
import { useAuthStore } from '@/stores/auth-store'
import type { ScanFinding } from '@/libs/scan-reviews/types'
import type { DisconnectedRepository, HistoryRepository, HistoryScan, KeptScan } from './types'

/**
 * The mock keeps no history of its own: disconnecting there removes everything, so tests put a kept
 * history under this key.
 */
const storageKey = 'policy-desk.disconnected-history.v1'
type StoredScan = Partial<KeptScan> & Pick<KeptScan, 'id' | 'repository_id' | 'created_at'>
type Kept = { repositories: DisconnectedRepository[]; scans: StoredScan[]; findings: Record<string, ScanFinding[]> }

function read(workspaceId: string): Kept {
  const empty: Kept = { repositories: [], scans: [], findings: {} }
  try { return { ...empty, ...(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as Record<string, Kept>)[workspaceId] } } catch { return empty }
}

/** sessionStorage 'e2e-history-fail' makes every history read fail. */
function failIfAsked() {
  if (window.sessionStorage.getItem('e2e-history-fail')) throw new ApiError('The server could not be reached.', 500)
}

async function seesReviews(workspaceId: string) {
  const me = useAuthStore.getState().user?.id
  return canReviewScans((await listWorkspaceMembers(workspaceId)).members.find((member) => member.userId === me)?.role)
}

const newestFirst = (a: StoredScan, b: StoredScan) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)
const withReview = (scan: StoredScan, reviews: boolean) => ({ ...scan, pr_title: scan.pr_title ?? null, review: reviews ? scan.review ?? null : null }) as HistoryScan

/** A kept scan and its flagged lines, for the mock review screens; null when the history has none. */
export function keptScanOf(workspaceId: string, scanId: string) {
  const kept = read(workspaceId)
  const scan = kept.scans.find((item) => item.id === scanId)
  return scan ? { scan, findings: kept.findings[scanId] ?? [] } : null
}

/** A connected repository as a kept scan names it. */
async function connectedRepository(workspaceId: string, repositoryId: string) {
  const found = (await mockRepositoryIntegration.listConnections(workspaceId)).flatMap((connection) => connection.repositories).find((item) => item.id === repositoryId)
  return found && { id: found.id, name: found.name, full_name: found.fullName, disconnected_at: null }
}

export const mockHistoryRepository: HistoryRepository = {
  async disconnectedRepositories(workspaceId) {
    await simulateMockLoading()
    failIfAsked()
    const reviews = await seesReviews(workspaceId)
    return read(workspaceId).repositories.map((repository) => reviews ? repository : { ...repository, review_count: null, open_review_count: null })
  },
  async scans(workspaceId, repositoryId, { offset, limit, outcome }) {
    await simulateMockLoading()
    failIfAsked()
    const reviews = await seesReviews(workspaceId)
    return read(workspaceId).scans
      .filter((scan) => scan.repository_id === repositoryId && (!outcome || (scan.review && (outcome === 'completed') === Boolean(scan.review.decision))))
      .sort(newestFirst).slice(offset, offset + limit).map((scan) => withReview(scan, reviews))
  },
  async counts(workspaceId, repositoryId) {
    await simulateMockLoading()
    failIfAsked()
    const reviews = await seesReviews(workspaceId)
    const scans = read(workspaceId).scans.filter((scan) => scan.repository_id === repositoryId)
    return { total: scans.length, open: reviews ? scans.filter((scan) => scan.review && !scan.review.decision).length : null, completed: reviews ? scans.filter((scan) => scan.review?.decision).length : null }
  },
  async scan(workspaceId, scanId) {
    await simulateMockLoading()
    const kept = read(workspaceId)
    const scan = kept.scans.find((item) => item.id === scanId)
    const repository = scan && (kept.repositories.find((item) => item.id === scan.repository_id) ?? await connectedRepository(workspaceId, scan.repository_id))
    if (!scan || !repository) throw new ApiError('Scan not found.', 404)
    return { ...withReview(scan, await seesReviews(workspaceId)), repository } as KeptScan
  },
  async findings(workspaceId, scanId) {
    await simulateMockLoading()
    return read(workspaceId).findings[scanId] ?? []
  },
}
