import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiScannerSetup } from './api'
import { mockScannerSetup } from './mock'

export type * from './types'

export const scannerSetupService = useRuntimeModeStore.getState().isProd ? apiScannerSetup : mockScannerSetup
