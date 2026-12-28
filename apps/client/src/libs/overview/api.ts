import { apiRequest, ApiRoute } from '@/libs/api/client'
import type { OverviewDates, OverviewNow, OverviewService } from './types'

export const apiOverviewService: OverviewService = {
  getNow(workspaceId, timeZone, signal) {
    return apiRequest<OverviewNow>(ApiRoute.workspaces.overview(workspaceId), {
      params: { time_zone: timeZone },
      signal,
    })
  },
  getDates(workspaceId, query, signal) {
    return apiRequest<OverviewDates>(ApiRoute.workspaces.overviewDates(workspaceId), {
      params: {
        from: query.from,
        to: query.to,
        time_zone: query.timeZone,
      },
      signal,
    })
  },
}
