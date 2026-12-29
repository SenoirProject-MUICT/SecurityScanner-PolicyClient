import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '@/libs/api/client'
import { type ResolvedChartRange } from '@/libs/dates'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import i18n from '@/libs/i18n/index.ts'
import { formatCount } from '@/components/charts/format'
import type { BucketUnit, ScanBucket, VerdictCounts } from '@/components/charts/scan-buckets'
import { browserTimeZone } from '@/libs/format'

type DateSpan = { from: string; to: string }
export type Counts = Record<string, number>
export type Bucket<T = Counts> = Pick<ScanBucket, 'start' | 'end' | 'hour'> & { counts: T }
export type TotalBucket<T = Counts> = Bucket<T> & { total: number }
export type TrendRepository = { repository_id: string; repository_name: string; disconnected: boolean; total: number; counts: VerdictCounts }
export type RecentScan = {
  id: string
  repository_id: string
  repository_name: string
  pr_number: number | null
  pr_title: string | null
  head_sha: string
  verdict: keyof VerdictCounts
  completed_at: string
  finding_count_total: number | null
  severity_counts: Counts
}
export type SeverityTotals = { critical: number; high: number; medium: number; low: number; info: number }
export type ReviewOutcomeCounts = { safe: number; open: number; risky: number }
export type ScanTrends = {
  mockHasHistory?: boolean
  range: DateSpan & {
    time_zone: string
    days: number
    unit: BucketUnit
    workspace_started_at: string
    workspace_started_date: string
    effective_from: string | null
    before_workspace_start: boolean
    cut_at_workspace_start: boolean
    previous: DateSpan | null
  }
  repository_ids: string[]
  results: {
    total: number
    counts: VerdictCounts
    untrusted_count: number
    buckets: ScanBucket[]
    recent: RecentScan[]
    previous: (DateSpan & { counts: VerdictCounts; total: number; untrusted_count: number }) | null
  }
  severity: {
    total: number
    counts: SeverityTotals
    buckets: TotalBucket<SeverityTotals>[]
    previous: (DateSpan & { total: number; counts: SeverityTotals }) | null
  }
  risk_types: {
    items: {
      key: string
      count: number
      finding_count: number
      previous_count: number | null
      previous_finding_count: number | null
    }[]
    buckets: Bucket[]
  }
  repositories: TrendRepository[]
  reviews: {
    total: number
    counts: ReviewOutcomeCounts
    buckets: TotalBucket<ReviewOutcomeCounts>[]
    median_wait_seconds: number | null
  } | null
}

export type RepositoryOption = { id: string; name: string; disconnected?: boolean }
const QUANTITY_KEYS: Record<string, { one: string; other: string }> = {
  scan: { one: 'scanTrends.quantity.scanOne', other: 'scanTrends.quantity.scanOther' },
  finding: { one: 'scanTrends.quantity.findingOne', other: 'scanTrends.quantity.findingOther' },
  review: { one: 'scanTrends.quantity.reviewOne', other: 'scanTrends.quantity.reviewOther' },
  day: { one: 'scanTrends.quantity.dayOne', other: 'scanTrends.quantity.dayOther' },
  hour: { one: 'scanTrends.quantity.hourOne', other: 'scanTrends.quantity.hourOther' },
  minute: { one: 'scanTrends.quantity.minuteOne', other: 'scanTrends.quantity.minuteOther' },
  second: { one: 'scanTrends.quantity.secondOne', other: 'scanTrends.quantity.secondOther' },
}
export const quantity = (count: number, word: string) => {
  const keys = QUANTITY_KEYS[word]
  if (!keys) return `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`
  // Select the singular or plural wording from the numeric count, then interpolate the formatted number.
  const key = count === 1 ? keys.one : keys.other
  return (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:${key}`, { count: formatCount(count), lng: i18n.language })
}
export const production = useRuntimeModeStore.getState().isProd
export const timeZone = browserTimeZone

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
