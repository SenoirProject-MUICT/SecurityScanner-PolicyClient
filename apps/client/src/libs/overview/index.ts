import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiOverviewService } from './api'
import { mockOverviewService } from './mock'

export type * from './types'
export { useOverviewDates, useOverviewNow, overviewQueryKeys } from './hooks'

export const overviewService = useRuntimeModeStore.getState().isProd
  ? apiOverviewService
  : mockOverviewService
