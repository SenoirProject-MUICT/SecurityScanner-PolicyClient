import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiScanner } from './api'
import { mockScanner } from './mock'

export type * from './types'

export const scannerService = useRuntimeModeStore.getState().isProd ? apiScanner : mockScanner
