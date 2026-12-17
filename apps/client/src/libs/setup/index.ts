import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiSetupService } from './api'
import { mockSetupService } from './mock'

export type * from './types'
const isProd = useRuntimeModeStore.getState().isProd
export const setupService = isProd ? apiSetupService : mockSetupService
