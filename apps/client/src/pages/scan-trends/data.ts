import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/libs/api/client'
import { type ResolvedChartRange } from '@/libs/dates'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { formatCount } from '@/components/charts/format'
import type { BucketUnit, ScanBucket, VerdictCounts } from '@/components/charts/scan-buckets'

type DateSpan = { from: string; to: string }
export type Counts = Record<string, number>
export type Bucket<T = Counts> = Pick<ScanBucket, 'start' | 'end' | 'hour'> & { counts: T }
export type TrendRepository = { repository_id: string; repository_name: string; disconnected: boolean; total: number; counts: VerdictCounts }
export type RecentScan = {
  id: string
  repository_id: string
  repository_name: string
  pr_number: number | null
  pr_title: string | null
  verdict: keyof VerdictCounts
  completed_at: string
}
export type ScanTrends = {
  mockHasHistory?: boolean
  range: DateSpan & {
    unit: BucketUnit
    workspace_started_date: string
    before_workspace_start: boolean
    cut_at_workspace_start: boolean
    previous: DateSpan | null
  }
  results: {
    total: number
    counts: VerdictCounts
    untrusted_count: number
    buckets: ScanBucket[]
    recent: RecentScan[]
    previous: { counts: VerdictCounts; total: number; untrusted_count: number } | null
  }
  severity: { total: number; counts: Counts; buckets: Bucket[]; previous: { counts: Counts } | null }
  risk_types: {
    items: { key: string; count: number; previous_count: number | null }[]
    buckets: Bucket[]
  }
  repositories: TrendRepository[]
  reviews: { total: number; counts: Counts; buckets: Bucket[]; median_wait_seconds: number | null } | null
}

export type RepositoryOption = { id: string; name: string; disconnected?: boolean }
export const quantity = (count: number, word: string) => `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`
export const production = useRuntimeModeStore.getState().isProd
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export function useScanTrends({
  workspaceId, range, ids, reviews, repositoriesReady, repositories, enabled = true,
}: {
  workspaceId: string
  range: ResolvedChartRange
  ids: readonly string[]
  reviews: boolean
  repositoriesReady: boolean
  repositories: RepositoryOption[]
  enabled?: boolean
}) {
  const zone = timeZone()
  return useQuery({
    queryKey: ['scan-trends', workspaceId, reviews, range.from, range.to, zone, ids,
      production ? null : repositories.map(({ id, name }) => [id, name])],
    enabled: Boolean(workspaceId) && enabled && (production || repositoriesReady),
    retry: false,
    staleTime: 30_000,
    queryFn: async ({ signal }): Promise<ScanTrends> => {
      if (!production) {
        const { readMockTrends } = await import('./mock')
        return readMockTrends(range, ids, reviews, repositories)
      }
      const params = new URLSearchParams({ from: range.from, to: range.to, time_zone: zone })
      for (const id of ids) params.append('repository_id', id)
      return apiRequest<ScanTrends>(`/workspaces/${encodeURIComponent(workspaceId)}/scans/trends?${params}`, { signal })
    },
  })
}
