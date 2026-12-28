import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { overviewService } from './index'
import type { OverviewDatesQuery } from './types'

export const overviewQueryKeys = {
  all: (workspaceId: string) => ['overview', workspaceId] as const,
  now: (workspaceId: string, timeZone: string) => ['overview', workspaceId, 'now', timeZone] as const,
  dates: (workspaceId: string, query: OverviewDatesQuery) =>
    ['overview', workspaceId, 'dates', query.from, query.to, query.timeZone] as const,
}

const shouldRetry = (failures: number, error: Error) =>
  !(error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 422 || error.status === 429))
  && failures < 1

export function useOverviewNow(workspaceId: string | null | undefined, timeZone: string, enabled = true) {
  const id = workspaceId ?? ''
  return useQuery({
    queryKey: overviewQueryKeys.now(id, timeZone),
    queryFn: ({ signal }) => overviewService.getNow(id, timeZone, signal),
    enabled: enabled && Boolean(id),
    staleTime: 30_000,
    refetchOnMount: 'always',
    retry: shouldRetry,
  })
}

export function useOverviewDates(
  workspaceId: string | null | undefined,
  query: OverviewDatesQuery,
  enabled = true,
) {
  const id = workspaceId ?? ''
  return useQuery({
    queryKey: overviewQueryKeys.dates(id, query),
    queryFn: ({ signal }) => overviewService.getDates(id, query, signal),
    enabled: enabled && Boolean(id) && Boolean(query.from) && Boolean(query.to),
    staleTime: 30_000,
    refetchOnMount: 'always',
    retry: shouldRetry,
    // Keep the previous dates' numbers visible while new dates load, never another workspace's data.
    placeholderData: (previous, prevQuery) => (prevQuery?.queryKey[1] === id ? previous : undefined),
  })
}
