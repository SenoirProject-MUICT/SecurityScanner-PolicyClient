import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { apiAccountDeletionService } from './api'
import { mockAccountDeletionService } from './mock'

export type {
  AccountDeletionAcceptInput,
  AccountDeletionAccepted,
  AccountDeletionBlocker,
  AccountDeletionConfirmation,
  AccountDeletionConfirmInput,
  AccountDeletionPreview,
  AccountDeletionService,
  AccountDeletionState,
} from './types'

const service = useRuntimeModeStore.getState().isProd ? apiAccountDeletionService : mockAccountDeletionService
export const getAccountDeletionPreview = service.preview.bind(service)
export const confirmAccountDeletion = service.confirm.bind(service)
export const acceptAccountDeletion = service.accept.bind(service)
export const getAccountDeletionStatus = service.status.bind(service)
